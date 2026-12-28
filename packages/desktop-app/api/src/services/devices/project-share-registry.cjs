'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { ignored, isPrivateHomePath } = require('./folder-sync-policy.cjs');
const {folderSyncRoot}=require('./folder-sync-storage.cjs');
const {AglitDriveReplicaSourceConflict}=require('./aglit-project-drive.cjs');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const id = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value) && value !== '.' && value !== '..';
const projectTeamId = value => id(value) || typeof value === 'string' && /^personal:[a-f0-9]{64}$/.test(value);
// A detached worker keeps its path throughout a reconnect. Inspect the kernel
// mount table once per overlapping catalog read, without walking any SMB volume.
// This is a display hint only. Opening a project still requires the owned worker
// and a readable volume. Never expose mount targets or credentials in the UI.
let readingMounts;
function macProjectVolumes() {
  if (readingMounts) return readingMounts;
  readingMounts = new Promise(resolve => {
    const timeout = setTimeout(() => resolve(null), 1500);
    require('node:child_process').execFile('/sbin/mount', [], { timeout: 1500, encoding: 'utf8' }, (error, output) => {
      clearTimeout(timeout);
      readingMounts = undefined;
      if (error) return resolve(null);
      const volumes = new Map();
      for (const line of output.split('\n')) {
        const match = /^\/\/[^@\s]+@(?:127\.0\.0\.1|aglit-project-[a-f0-9]{16}\.localhost):\d+\/([a-zA-Z0-9._-]+) on (\/.*\/aglit-smb-[^/\s]+) \(smbfs\b/.exec(line);
        if (match) volumes.set(match[2], match[1]);
      }
      resolve(volumes);
    });
  });
  return readingMounts;
}

async function directory(target) {
  const parent = path.dirname(target);
  if (parent !== target) {
    try { const stat = await fs.lstat(parent); if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Unsafe sync directory'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; await directory(parent); }
  }
  try { await fs.mkdir(target, {mode:0o700}); } catch(error) { if(error.code !== 'EEXIST') throw error; }
  const stat = await fs.lstat(target);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Unsafe sync directory');
  if (await fs.realpath(target) !== path.resolve(target)) throw Error('Sync directory has a symbolic-link ancestor');
  if (process.getuid && stat.uid !== process.getuid()) throw Error('Sync directory belongs to another OS user');
}
async function readRegular(file) {
  const flags = require('node:fs').constants;
  const handle = await fs.open(file,flags.O_RDONLY | (flags.O_NOFOLLOW || 0));
  try {
    const before = await handle.stat();
    if (!before.isFile()) throw Error('Only regular files can synchronize');
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || bytes.length !== before.size) throw Error('Source changed during read; retrying later');
    return {bytes,stat:after};
  } finally { await handle.close(); }
}
async function json(file, fallback) {
  try { const {bytes} = await readRegular(file); return JSON.parse(bytes.toString('utf8')); }
  catch (error) { if(error.code === 'ENOENT') return fallback; throw error; }
}
async function atomic(file, bytes) {
  await directory(path.dirname(file));
  const temporary = path.join(path.dirname(file),'.sync-'+crypto.randomUUID());
  try { await fs.writeFile(temporary,bytes,{mode:0o600,flag:'wx'}); await fs.rename(temporary,file); } finally { await fs.unlink(temporary).catch(error => { if(error.code !== 'ENOENT') throw error; }); }
}
class ProjectShareRegistry {
  constructor({profile, root = folderSyncRoot(), authorize, layout, mounts, onChange, now = Date.now}) {
    this.root = path.resolve(root);
    this.profile = hash('current-employee-layout-v2\0' + profile);
    this.index = path.join(this.root, '.profiles', this.profile + '.json');
    Object.assign(this, {authorize, layout, mounts, onChange, now});
    this.projectSources = new Map();
    this.layoutErrors = new Map();
    this.jobs = new Map();
    this.queue = Promise.resolve();
    this.updatePauseUntil = 0;
  }
  locations(employeeId,folderId) {
    if (!id(employeeId) || !id(folderId)) throw Error('Invalid employee or folder identity');
    const base=path.join(this.root,employeeId,folderId);
    return {base,source:this.projectSources.get(employeeId+'/'+folderId)||path.join(base,'source'),state:path.join(base,'state'),recovery:path.join(base,'recovery'),blocks:path.join(base,'blocks'),logs:path.join(base,'logs'),config:path.join(base,'state','config.json'),receipt:path.join(base,'state','receipt.json')};
  }
  async registeredFolders() {
    const index = await json(this.index, []);
    if (!Array.isArray(index)) throw Error('Invalid sync index');
    return index;
  }
  async readRegisteredFolder(key, location) {
    const record = await json(location.config, null);
    if (!record || record.profile !== this.profile ||
        record.employeeId !== key.employeeId || record.folder.id !== key.folderId) {
      throw Error('Sync configuration binding changed');
    }
    if (Object.hasOwn(record.scope, 'workspaceId') || Object.hasOwn(record.folder.source ?? {}, 'workspace_id')) {
      throw Error('Outdated project state; create a new synchronized folder');
    }
    return record;
  }
  async registeredFolder(employeeId, folderId) {
    const index = await this.registeredFolders();
    const key = index.find(item => item.employeeId === employeeId && item.folderId === folderId);
    if (!key) throw Error('Project is no longer registered');
    return this.readRegisteredFolder(key, this.locations(employeeId, folderId));
  }
  async records() {
    await this.layout?.initialize(this.profile);
    const index = await this.registeredFolders();
    const records=[];
    for(const key of index) {
      const location=this.locations(key.employeeId,key.folderId);
      const record=await this.readRegisteredFolder(key, location);
      if(this.layout && record.folder.role === 'share' && await this.authorize(record.scope).then(()=>true,()=>false)) {
        const key=record.employeeId+'/'+record.folder.id;
        try {
          const source=await this.layout.prepare(record,{...location,source:path.join(location.base,'source')},this.jobs.has(key)&&this.projectSources.has(key),ignored);
          this.layoutErrors.delete(key);this.projectSources.set(key,source);
          if(record.folder.path && record.folder.path!==source) {record.folder.path=source;await atomic(location.config,JSON.stringify(record));}
        } catch(error) {
          if(!(error instanceof AglitDriveReplicaSourceConflict)&&error.code!=='ENOENT')throw error;
          // Keep the original record/index and retained sources. A removed local
          // folder must not stop synchronization of unrelated owned projects.
          this.projectSources.delete(key);this.layoutErrors.set(key,error);
        }
      }
      records.push(record);
    }
    return records;
  }
  async configure(scope, folders) {
    const operation=this.queue.catch(()=>{}).then(async()=>{
      await this.authorize(scope);
      if(!Array.isArray(folders) || new Set(folders.map(f=>f.id)).size!==folders.length) throw Error('Folders must be uniquely identified');
      // Follow records whose leftover replica folder is gone but whose binding is unchanged.
      const retained = new WeakSet();
      const canonicalPath = async folder => {
        try {
          return await fs.realpath(folder.path) === path.resolve(folder.path) && (await fs.lstat(folder.path)).isDirectory();
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          // Keep a missing path only when its entire registered binding is unchanged.
          // Removing or updating another project should not require restoring this path.
          const existing = await json(this.locations(scope.employeeId, folder.id).config, null);
          const unchanged = existing?.profile === this.profile && isDeepStrictEqual(existing.scope, scope) &&
            isDeepStrictEqual(existing.folder, folder);
          if (unchanged) retained.add(folder);
          return unchanged;
        }
      };
      for(const folder of folders) {
        if(folder.team_id!==undefined&&(!projectTeamId(folder.team_id)||!folder.account_group_id))throw Error('Project team requires an account group');
        if(Object.hasOwn(folder.source??{},'workspace_id'))throw Error('Workspace is not a synchronized connection identity');
        if(folder.account_group_id!==undefined&&(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(folder.account_group_id)))throw Error('Invalid account folder identity');
        if(!id(folder.id) || typeof folder.name!=='string' || !folder.name.trim() || folder.name.length>100 || typeof folder.enabled!=='boolean' || !['share','follow'].includes(folder.role) || !Array.isArray(folder.excludes) || folder.excludes.length>64 || folder.excludes.some(v=>typeof v!=='string'||!v||v.length>200||v.includes('\\')||v.split('/').includes('..'))) throw Error('Invalid folder configuration');
        if(folder.role==='share') {
          if(typeof folder.path!=='string'||!path.isAbsolute(folder.path)||path.resolve(folder.path)===path.parse(folder.path).root || !(await canonicalPath(folder))) throw Error('Choose an existing canonical source directory');
          if(path.resolve(folder.path)===os.homedir() || this.layout && path.resolve(folder.path)===this.layout.root || path.resolve(folder.path).startsWith(this.root+path.sep)) throw Error('Choose a project folder outside the sync data directory');
          if(isPrivateHomePath(path,os.homedir(),folder.path))throw Error('Private application and credential directories cannot be shared');
        } else if(folder.path!==undefined && (typeof folder.path!=='string' || !path.isAbsolute(folder.path) ||
          !(await canonicalPath(folder)) ||
          // The layout checks read the folder, so they cannot run on one that is gone.
          !retained.has(folder) &&
          !(this.layout && (this.layout.isReplicaPath(folder.path,scope.employeeId,folder.id) || await this.layout.groupAt(scope.ownerId,folder.path)===folder.account_group_id || this.layout.isProjectPath(folder.path,folder.name))) &&
          (path.dirname(path.dirname(path.dirname(path.resolve(folder.path))))!==this.root || path.basename(folder.path)!=='source'))) {
          throw Error('A replica path must be an existing canonical managed source directory');
        } else if(!folder.source || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(folder.source.device_id||'') || !id(folder.source.employee_id) || !id(folder.source.folder_id) || !/^[a-f0-9]{64}$/.test(folder.source.identity_fingerprint||'')) throw Error('Valid source connection details are required');
      }
      const records=await this.records();
      const others=records.filter(r=>r.employeeId!==scope.employeeId||r.scope.ownerId!==scope.ownerId||r.scope.employeeId!==scope.employeeId);
      for(const folder of folders) {
        let location=this.locations(scope.employeeId,folder.id);
        const existing=await json(location.config,null);
        if(existing && (existing.profile!==this.profile || existing.scope.ownerId!==scope.ownerId || existing.scope.deviceId!==scope.deviceId || existing.scope.employeeId!==scope.employeeId)) throw Error('Folder belongs to a different runtime or owner');
        if(existing && existing.folder.role!==folder.role) throw Error('Create a new folder when changing its direction');
        if(existing && folder.role==='follow' && JSON.stringify(existing.folder.source)!==JSON.stringify(folder.source)) throw Error('Create a new folder when changing its source');
        await this.authorize(scope);
        if(this.layout && folder.role === 'share') {
          const key=scope.employeeId+'/'+folder.id;
          try {
            const source=await this.layout.prepare({version:1,profile:this.profile,employeeId:scope.employeeId,scope,folder},{...location,source:path.join(location.base,'source')},this.jobs.has(key)&&this.projectSources.has(key),ignored);
            this.layoutErrors.delete(key);this.projectSources.set(key,source);
            if(folder.path)folder.path=source;
            location=this.locations(scope.employeeId,folder.id);
          } catch(error) {
            if((!(error instanceof AglitDriveReplicaSourceConflict)&&error.code!=='ENOENT')||!existing||!isDeepStrictEqual(existing.folder,folder))throw error;
            // Preserve the unchanged bound record and both sources. Its error
            // must not prevent an unrelated project from joining this profile.
            this.layoutErrors.set(key,error);continue;
          }
        }
        // An unchanged persisted binding already has its directories and config.
        // Keep validation and layout reconciliation above, then only rewrite the index.
        if(existing && isDeepStrictEqual(existing.scope,scope) && isDeepStrictEqual(existing.folder,folder))continue;
        await directory(location.state);
        await atomic(location.config,JSON.stringify({version:1,profile:this.profile,employeeId:scope.employeeId,scope,folder}));
      }
      // Removing a configuration disables it; source files and receipts are retained.
      await this.authorize(scope);
      await atomic(this.index,JSON.stringify([...others.map(r=>({employeeId:r.employeeId,folderId:r.folder.id})),...folders.map(f=>({employeeId:scope.employeeId,folderId:f.id}))]));
      if (process.platform === 'win32') {
        await this.mounts?.reconcileWindows?.(folders.map(folder => ({
          employeeId:scope.employeeId, scope, folder
        })), scope);
      }
      this.onChange?.();
      return this.list(scope);
    });
    this.queue=operation; return operation;
  }
  async list(scope) {
    await this.authorize(scope);
    await this.layout?.initialize(this.profile);
    const keys = (await this.registeredFolders()).filter(key => key.employeeId === scope.employeeId);
    const registered = await Promise.all(keys.map(key => this.readRegisteredFolder(key, this.locations(key.employeeId, key.folderId))));
    const records = registered.filter(record => record.scope.ownerId === scope.ownerId &&
      record.scope.deviceId === scope.deviceId && record.scope.employeeId === scope.employeeId);
    const volumes = process.platform === 'darwin' && records.some(record =>
      record.folder.enabled && record.folder.role === 'follow' && this.usesProjectShare(record) &&
      this.mounts.status(record).directory) ? await macProjectVolumes() : undefined;
    return records.map(record => {
      const location = this.locations(scope.employeeId,record.folder.id);
      const supported = this.usesProjectShare(record);
      const {directory, mountPoint, failure} = supported ? this.mounts.status(record) : {};
      const layoutError = this.layoutErrors.get(record.employeeId+'/'+record.folder.id);
      const missingVolume = process.platform === 'darwin' && record.folder.role === 'follow' &&
        directory && volumes?.get(directory) !== record.folder.account_group_id;
      const available = supported && (record.folder.role === 'share' || Boolean(directory && !missingVolume));
      const blocked = layoutError || failure || !supported;
      // A follower's state directory contains registration data, not project files.
      const projectPath = directory || (!blocked && mountPoint) || record.folder.path || location.source;
      return {...record.folder, local_path:projectPath,
        status:!record.folder.enabled ? 'paused' : blocked ? 'blocked' : available ? 'current' : 'pending',
        message:layoutError?.message || failure?.message || (!supported ? this.unavailable(record) :
          missingVolume ? (volumes ? 'Project share disconnected. Waiting for the mount to return.' :
            'Cannot confirm the project mount. Waiting for a fresh status.') :
          available ? '' : 'Open the project to connect its SMB share.'),
        revision:'', last_synced_at:'', transferred_bytes:0,
        ...(failure?.challengeId ? {auth_challenge_id:failure.challengeId, console_url:failure.consoleUrl} : {})};
    });
  }
  unavailable(record) {
    return record.folder.account_group_id ? 'This device cannot host or open this SMB project.' : 'Register the original project folder to enable SMB access.';
  }
  async rebind(scope,folderId,target) {
    const operation=this.queue.catch(()=>{}).then(async()=>{
      const record=await this.shared(scope,folderId);
      if(record.folder.role !== 'share') throw Error('Change the folder on the original SMB source computer');
      if(!this.layout||!record.folder.account_group_id)throw Error('Registered project drive required');
      const location = this.locations(scope.employeeId,folderId);
      const result = await this.layout.rebind(record,location,target,()=>this.authorize(scope));
      await atomic(location.config,JSON.stringify({...record,folder:{...record.folder,path:result.source}}));
      const key = record.employeeId+'/'+record.folder.id;
      this.projectSources.set(key,result.source);
      this.layoutErrors.delete(key);
      this.onChange?.();
      return result;
    });
    this.queue=operation;
    return operation;
  }
  usesProjectShare(record) {
    return Boolean(this.mounts && (process.platform === 'darwin' || this.mounts.supports(record)) && record.folder.account_group_id);
  }
  async appliedProjectPath(record) {
    const current=await this.shared(record.scope,record.folder.id);
    if(current.scope.deviceId!==record.scope.deviceId||!isDeepStrictEqual(current.folder,record.folder))return null;
    // Opening the registered local path does not require support for hosting SMB.
    if(current.folder.role==='share' && current.folder.account_group_id)
      return typeof current.folder.path==='string' && path.isAbsolute(current.folder.path) ? current.folder.path : null;
    return this.usesProjectShare(current) ? this.mounts.open(current) : null;
  }
  async shared(scope,folderId) {
    await this.authorize(scope);
    const record=(await this.records()).find(r=>r.employeeId===scope.employeeId&&r.scope.employeeId===scope.employeeId&&r.scope.ownerId===scope.ownerId&&r.folder.id===folderId&&r.folder.enabled);
    if(!record) throw Error('Source folder is not shared');
    const layoutError=this.layoutErrors.get(record.employeeId+'/'+record.folder.id);
    if(layoutError)throw layoutError;
    return record;
  }
  async run(scope,folderId,authentication,resolvePaths=[],foreground=false) {
    if(this.closed || this.updatePauseUntil>this.now()) throw Error('Project access is paused');
    if(resolvePaths.length) throw Error('SMB projects have no replica conflicts to resolve');
    const record = await this.shared(scope,folderId);
    if(!this.usesProjectShare(record)) throw Error(this.unavailable(record));
    if(record.folder.role === 'share') return;
    const key = scope.employeeId+'/'+folderId;
    if(this.jobs.has(key)) return this.jobs.get(key);
    const job = this.mounts.open(record,authentication,foreground).catch(error => {
      if(!this.mounts.status(record).failure?.challengeId) throw error;
    }).finally(() => {
      this.jobs.delete(key);
      this.onChange?.();
    });
    this.jobs.set(key,job);
    await job;
  }
  pauseForUpdate(){this.updatePauseUntil=this.now()+15000;}
  get activeTransfers(){return this.jobs.size;}
  start(){this.closed=false;}
  stop(){this.closed=true;}
}
module.exports={ProjectShareRegistry,hash,ignored};
