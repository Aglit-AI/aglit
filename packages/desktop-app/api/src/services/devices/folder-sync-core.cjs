'use strict';

// Embedded multi-writer engine. Only the injected authenticated Aglit
// transport can contact another device.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { projectSyncExcludes, ignored, isPrivateHomePath } = require('./folder-sync-policy.cjs');
const {folderSyncRoot}=require('./folder-sync-storage.cjs');
const {AglitDriveReplicaSourceConflict}=require('./aglit-project-drive.cjs');
const BLOCK = 64 * 1024;
const MAX_RECEIVER_SESSIONS = 4;
const MAX_OUTBOUND_SESSIONS = 4;
const MAX_SCAN_ENTRIES = 100_000;
const SCAN_PAUSE_MS = 10;
const SCAN_BUDGET_MESSAGE = 'Folder scan exceeded the 100,000-entry budget. Exclude large generated directories in .aglitignore or sync a smaller folder.';
const pauseScan = () => new Promise(resolve => setTimeout(resolve, SCAN_PAUSE_MS));
const RECEIVER_SESSION_TTL_MS = 600_000;
// A pending transfer wakes again in 500 ms and the periodic check runs every
// 30–35 seconds. Allow time for a 60-second private request before reclaiming.
const STALLED_RECEIVER_MS = 120_000;
const syncEngineTimingEnabled=process.env.NODE_ENV==='development'&&Boolean(process.env.AGLIT_DEV_SOURCE_ROOT);
let syncEngineTimingWindow=0,syncEngineTimingCount=0,syncEngineOrdinaryTimingCount=0;
function reportSyncEnginePhase(phase,started,counts={}) {
  if(!syncEngineTimingEnabled)return;
  const elapsedMs=Math.round(performance.now()-started);
  if(elapsedMs<1000&&!['peer-selection','request-started','exchange-session-rejected'].includes(phase))return;
  const now=Date.now();if(now-syncEngineTimingWindow>=60000){syncEngineTimingWindow=now;syncEngineTimingCount=0;syncEngineOrdinaryTimingCount=0;}
  // Reserve half the unchanged total budget for slow completed phases.
  if(syncEngineTimingCount>=24||elapsedMs<5000&&syncEngineOrdinaryTimingCount>=12)return;
  syncEngineTimingCount++;if(elapsedMs<5000)syncEngineOrdinaryTimingCount++;
  const event={phase,elapsedMs};
  for(const key of ['offered','peers','selected','requestedBlocks','sentBlocks','scannedFiles'])
    if(Number.isSafeInteger(counts[key])&&counts[key]>=0&&counts[key]<=100000)event[key]=counts[key];
  if(Number.isSafeInteger(counts.scannedBytes)&&counts.scannedBytes>=0&&counts.scannedBytes<=2**40)event.scannedBytes=counts.scannedBytes;
  if(Number.isSafeInteger(counts.receiverSessions)&&counts.receiverSessions>=0&&counts.receiverSessions<=4)event.receiverSessions=counts.receiverSessions;
  if(counts.nonzeroOffset===0||counts.nonzeroOffset===1)event.nonzeroOffset=counts.nonzeroOffset;
  if(process.env.AGLIT_DEV_USER_DATA_PATH)void fs.appendFile(
    path.join(process.env.AGLIT_DEV_USER_DATA_PATH,'logs','perf.log'),
    JSON.stringify({event:'DevFolderSyncPhase',observedAt:now,...event})+'\n','utf8').catch(()=>{});
  console.info('[FolderSyncEngineTiming]',event);
}
if(syncEngineTimingEnabled)console.info('[FolderSyncEngineTiming]',{phase:'engine-loaded',elapsedMs:0});
const {deflateRawSync,inflateRawSync}=require('node:zlib');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const FETCH_HEAD_PATH = '.git/FETCH_HEAD';
class SourceChangedError extends Error {
  constructor(message,file){super(message);this.path=file;}
}
function fetchHeadChanged(name,file,error) {
  return name===FETCH_HEAD_PATH && error.path===file && (error instanceof SourceChangedError || error.code==='ENOENT');
}
function outboundBinding(record,peer) {
  return JSON.stringify([record.scope.ownerId,record.scope.deviceId,record.scope.employeeId,record.folder.id,peer.device_id,peer.employee_id,peer.folder_id,peer.identity_fingerprint]);
}
const id = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value) && value !== '.' && value !== '..';
const projectTeamId = value => id(value) || typeof value === 'string' && /^personal:[a-f0-9]{64}$/.test(value);
function relative(value) {
  if (typeof value !== 'string' || value.length > 1024 || value.includes('\\') || value.includes('\0') ||
      value.split('/').some(part => !part || part === '.' || part === '..' || /[:\x00-\x1f<>"|?*]/.test(part) || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw Error('Unsafe synchronized path');
  return value;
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
async function safeFile(root, name, createParents = false) {
  relative(name);
  let current = root;
  const rootStat = await fs.lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || await fs.realpath(root) !== path.resolve(root)) throw Error('Unsafe source directory');
  const parts = name.split('/');
  for (let index=0; index<parts.length; index++) {
    current = path.join(current,parts[index]);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink() || (index < parts.length-1 ? !stat.isDirectory() : !stat.isFile())) throw Error('Symlinks and non-regular files cannot synchronize');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (createParents && index < parts.length-1) await directory(current);
      else if (index < parts.length-1) return current;
    }
  }
  return path.join(root,...parts);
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
async function sourceFile(root,name,excludes) {
  relative(name);
  const resolved=await fs.realpath(path.join(root,...name.split('/')));
  const local=path.relative(root,resolved).split(path.sep).join('/');
  if(!local||local==='..'||local.startsWith('../')||path.isAbsolute(local))throw Error('Source link leaves its configured folder');
  if(ignored(local,excludes))throw Error('Source link targets excluded content');
  return safeFile(root,local);
}
async function streamRegular(file, onBlock) {
  const { O_RDONLY, O_NOFOLLOW } = require('node:fs').constants;
  const handle = await fs.open(file, O_RDONLY | (O_NOFOLLOW || 0));
  try {
    const before = await handle.stat();
    if (!before.isFile()) throw Error('Only regular files can synchronize');
    const digest = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(BLOCK);
    for (let offset = 0; offset < before.size;) {
      const length = Math.min(BLOCK, before.size - offset);
      let filled = 0;
      while (filled < length) {
        const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled);
        if (!bytesRead) throw new SourceChangedError('Source changed during read; retrying later',file);
        filled += bytesRead;
      }
      const block = buffer.subarray(0, length);
      digest.update(block);
      if (onBlock) await onBlock(block, offset / BLOCK);
      offset += length;
    }
    const after = await handle.stat();
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs)
      throw new SourceChangedError('Source changed during read; retrying later',file);
    return { hash: digest.digest('hex'), size: before.size };
  } finally { await handle.close(); }
}

async function atomicStream(file, write, beforeReplace, mode = 0o600) {
  await directory(path.dirname(file));
  const temporary = path.join(path.dirname(file), '.sync-' + crypto.randomUUID());
  const handle = await fs.open(temporary, 'wx', mode);
  try {
    try { await write(handle); } finally { await handle.close(); }
    if (!beforeReplace || await beforeReplace()) {
      await fs.rename(temporary, file);
      return true;
    }
    return false;
  } finally {
    await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

async function json(file, fallback) {
  try { const {bytes} = await readRegular(file); return JSON.parse(bytes.toString('utf8')); }
  catch (error) { if(error.code === 'ENOENT') return fallback; throw error; }
}
// An account peer can seed a replica, but an older confirmation cannot make a
// configured source known to be unavailable current again.
function sourceIsPending(record, receipt) {
  return Boolean(record.folder.source) && (receipt.source_unavailable === true ||
    !receipt.source_confirmed_at && !(record.folder.account_group_id && receipt.peer_confirmed_at));
}
async function syncExcludes(root, excludes = []) {
  const result=[...excludes];
  for(const name of ['.aglitignore','.aglit-config'])try {
    const file = await safeFile(root,name);
    if ((await fs.lstat(file)).size > 65536) throw Error(name+' exceeds 64 KB');
    const {bytes} = await readRegular(file);
    if (bytes.length > 65536) throw Error(name+' exceeds 64 KB');
    const text=bytes.toString('utf8');
    result.push(...(name==='.aglitignore'?text.split(/\r?\n/):projectSyncExcludes(JSON.parse(text),process.platform)));
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return result;
}
async function atomic(file, bytes) {
  await directory(path.dirname(file));
  const temporary = path.join(path.dirname(file),'.sync-'+crypto.randomUUID());
  try { await fs.writeFile(temporary,bytes,{mode:0o600,flag:'wx'}); await fs.rename(temporary,file); } finally { await fs.unlink(temporary).catch(error => { if(error.code !== 'ENOENT') throw error; }); }
}
const {serialize, deserialize} = require('node:v8');
const blobNames = new WeakMap();

// Commit immutable message bytes before their cursor. Retrying a frame only
// rewrites the small cursor, the pending request or response, and new chunks.
async function writeCheckpoint(dir, session) {
  await directory(dir);
  const capacity=await fs.statfs(dir);
  if(capacity.bavail*capacity.bsize < 256*1024*1024+(session.outgoing?.length??0))
    throw Error('Insufficient disk headroom for synchronization checkpoint');
  const used = new Set();
  async function blob(bytes) {
    if (!bytes?.length) return null;
    let name = blobNames.get(bytes);
    if (name?.dir !== dir) {
      const digest = hash(bytes);
      await atomic(path.join(dir, digest), bytes);
      name = {dir, digest};
      blobNames.set(bytes, name);
    }
    used.add(name.digest);
    return name.digest;
  }
  const incoming = [];
  for (const bytes of session.incoming) if (bytes.length) incoming.push(await blob(bytes));
  const outgoing = await blob(session.outgoing);
  await atomic(path.join(dir, 'cursor'), serialize({...session, incoming, outgoing, busy:false, initializing:false}));
  for (const name of await fs.readdir(dir)) {
    if (/^[a-f0-9]{64}$/.test(name) && !used.has(name)) await fs.unlink(path.join(dir,name));
  }
}
async function readCheckpoint(dir) {
  let bytes;
  try { ({bytes} = await readRegular(path.join(dir,'cursor'))); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const session = deserialize(bytes);
  async function blob(digest) {
    if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('Invalid synchronization checkpoint');
    const {bytes} = await readRegular(path.join(dir,digest));
    if (hash(bytes) !== digest) throw Error('Damaged synchronization checkpoint');
    blobNames.set(bytes,{dir,digest});
    return bytes;
  }
  session.outgoing = session.outgoing && await blob(session.outgoing);
  const incoming = [];
  for (const digest of session.incoming) incoming.push(await blob(digest));
  session.incoming = incoming;
  return session;
}

class FolderSyncCore {
  constructor({profile, root = folderSyncRoot(), authorize, request, connection, selectPeers, layout, onChange, now = Date.now}) {
    this.onChange = onChange;
    this.layout=layout;this.projectSources=new Map();this.layoutErrors=new Map();this.root=path.resolve(root); this.profile=hash('current-employee-layout-v2\0'+profile); this.authorize=authorize; this.request=request; this.now=now;
    this.index=path.join(this.root,'.profiles',this.profile+'.json'); this.jobs=new Map();  this.cache=new Map(); this.closed=false;
    this.savedDocuments=new WeakMap();
    this.queue=Promise.resolve(); this.budgetQueue=Promise.resolve(); this.connection=connection; this.selectPeers=selectPeers; this.documents=new Map(); this.locks=new Map(); this.sessions=new Map(); this.checkpointWriters=new Set(); this.outbound=new Map();this.openingOutbound=0; this.watches=new Map(); this.dirty=new Set(); this.availableBlocks=new Set(); this.neededBlocks=new Map(); this.peerCursors=new Map(); this.blockSources=new Map(); this.updatePauseUntil=0;
  }
  locations(employeeId,folderId) {
    if (!id(employeeId) || !id(folderId)) throw Error('Invalid employee or folder identity');
    const base=path.join(this.root,employeeId,folderId);
    return {base,source:this.projectSources.get(employeeId+'/'+folderId)||path.join(base,'source'),state:path.join(base,'state'),recovery:path.join(base,'recovery'),blocks:path.join(base,'blocks'),logs:path.join(base,'logs'),config:path.join(base,'state','config.json'),receipt:path.join(base,'state','receipt.json')};
  }
  async records() {
    await this.layout?.initialize(this.profile);
    const index=await json(this.index,[]);
    if (!Array.isArray(index) || index.length > 256) throw Error('Invalid sync index');
    const records=[];
    for(const key of index) {
      const location=this.locations(key.employeeId,key.folderId);
      const record=await json(location.config,null);
      if (!record || record.profile !== this.profile || record.employeeId !== key.employeeId || record.folder.id !== key.folderId) throw Error('Sync configuration binding changed');
      if(Object.hasOwn(record.scope,'workspaceId')||Object.hasOwn(record.folder.source??{},'workspace_id'))throw Error('Outdated project state; create a new synchronized folder');
      if(this.layout && await this.authorize(record.scope).then(()=>true,()=>false)) {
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
      if(!Array.isArray(folders) || folders.length>16 || new Set(folders.map(f=>f.id)).size!==folders.length) throw Error('At most 16 uniquely identified folders are supported');
      for(const folder of folders) {
        if(folder.team_id!==undefined&&(!projectTeamId(folder.team_id)||!folder.account_group_id))throw Error('Project team requires an account group');
        if(Object.hasOwn(folder.source??{},'workspace_id'))throw Error('Workspace is not a synchronized connection identity');
        if(folder.account_group_id!==undefined&&(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(folder.account_group_id)))throw Error('Invalid account folder identity');
        if(!id(folder.id) || typeof folder.name!=='string' || !folder.name.trim() || folder.name.length>100 || typeof folder.enabled!=='boolean' || !['share','follow'].includes(folder.role) || !Array.isArray(folder.excludes) || folder.excludes.length>64 || folder.excludes.some(v=>typeof v!=='string'||!v||v.length>200||v.includes('\\')||v.split('/').includes('..'))) throw Error('Invalid folder configuration');
        if(folder.role==='share') {
          if(typeof folder.path!=='string'||!path.isAbsolute(folder.path)||path.resolve(folder.path)===path.parse(folder.path).root || await fs.realpath(folder.path)!==path.resolve(folder.path) || !(await fs.lstat(folder.path)).isDirectory()) throw Error('Choose an existing canonical source directory');
          if(path.resolve(folder.path)===os.homedir() || this.layout && path.resolve(folder.path)===this.layout.root || path.resolve(folder.path).startsWith(this.root+path.sep)) throw Error('Choose a project folder outside the sync data directory');
          if(isPrivateHomePath(path,os.homedir(),folder.path))throw Error('Private application and credential directories cannot be shared');
        } else if(folder.path!==undefined && (typeof folder.path!=='string' || !path.isAbsolute(folder.path) ||
          await fs.realpath(folder.path)!==path.resolve(folder.path) || !(await fs.lstat(folder.path)).isDirectory() ||
          !(this.layout && (this.layout.isReplicaPath(folder.path,scope.employeeId,folder.id) || await this.layout.groupAt(scope.ownerId,folder.path)===folder.account_group_id || this.layout.isProjectPath(folder.path,folder.name))) &&
          (path.dirname(path.dirname(path.dirname(path.resolve(folder.path))))!==this.root || path.basename(folder.path)!=='source'))) {
          throw Error('A replica path must be an existing canonical managed source directory');
        } else if(!folder.source || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(folder.source.device_id||'') || !id(folder.source.employee_id) || !id(folder.source.folder_id) || !/^[a-f0-9]{64}$/.test(folder.source.identity_fingerprint||'')) throw Error('Valid source connection details are required');
      }
      const records=await this.records();
      const others=records.filter(r=>r.employeeId!==scope.employeeId||r.scope.ownerId!==scope.ownerId||r.scope.employeeId!==scope.employeeId);
      if(others.length+folders.length>256)throw Error('This runtime has reached its synchronized-folder limit');
      for(const folder of folders) {
        let location=this.locations(scope.employeeId,folder.id);
        const existing=await json(location.config,null);
        if(existing && (existing.profile!==this.profile || existing.scope.ownerId!==scope.ownerId || existing.scope.deviceId!==scope.deviceId || existing.scope.employeeId!==scope.employeeId)) throw Error('Folder belongs to a different runtime or owner');
        if(existing && existing.folder.role!==folder.role) throw Error('Create a new folder when changing its direction');
        if(existing && folder.role==='follow' && JSON.stringify(existing.folder.source)!==JSON.stringify(folder.source)) throw Error('Create a new folder when changing its source');
        await this.authorize(scope);
        if(this.layout) {
          const key=scope.employeeId+'/'+folder.id;
          try {
            const source=await this.layout.prepare({version:1,profile:this.profile,employeeId:scope.employeeId,scope,folder},{...location,source:path.join(location.base,'source')},this.jobs.has(key)&&this.projectSources.has(key),ignored);
            this.layoutErrors.delete(key);this.projectSources.set(key,source);
            if(folder.path)folder.path=source;
            location=this.locations(scope.employeeId,folder.id);
          } catch(error) {
            if(!(error instanceof AglitDriveReplicaSourceConflict)||!existing||!isDeepStrictEqual(existing.folder,folder))throw error;
            // Preserve the unchanged bound record and both sources. Its error
            // must not prevent an unrelated project from joining this profile.
            this.layoutErrors.set(key,error);continue;
          }
        }
        // An unchanged persisted binding already has its directories and config.
        // Keep validation and layout reconciliation above, then only rewrite the index.
        if(existing && isDeepStrictEqual(existing.scope,scope) && isDeepStrictEqual(existing.folder,folder))continue;
        for(const dir of [location.source,location.state,location.recovery,location.blocks,location.logs]) await directory(dir);
        if(!existing&&folder.role==='follow')await atomic(location.receipt,JSON.stringify({files:{},initializing:true,...(folder.path?{import_local_files:true}:{})}));
        await atomic(location.config,JSON.stringify({version:1,profile:this.profile,employeeId:scope.employeeId,scope,folder}));
        if(existing && JSON.stringify(existing.folder.excludes)!==JSON.stringify(folder.excludes)) {
          const receipt=await json(location.receipt,null);
          if(receipt){receipt.revision='';await atomic(location.receipt,JSON.stringify(receipt));}
        }
      }
      // Removing a configuration disables it; source files and receipts are retained.
      await this.authorize(scope);
      await atomic(this.index,JSON.stringify([...others.map(r=>({employeeId:r.employeeId,folderId:r.folder.id})),...folders.map(f=>({employeeId:scope.employeeId,folderId:f.id}))]));
      this.onChange?.();
      const enabled=new Set(folders.filter(folder=>folder.enabled).map(folder=>folder.id));
      for(const binding of this.outbound.keys()){const [owner,,employee,folder]=JSON.parse(binding);if(owner===scope.ownerId&&employee===scope.employeeId&&!enabled.has(folder))this.outbound.delete(binding);}
      for(const binding of this.sessions.keys()){const [owner,employee,agent,folder]=JSON.parse(binding);if(owner===scope.ownerId&&employee===scope.employeeId&&agent===scope.employeeId&&!enabled.has(folder))this.sessions.delete(binding);}
      if(this.timer){await this.refreshWatches(await this.records());this.wake();}
      return this.list(scope);
    });
    this.queue=operation; return operation;
  }
  async list(scope) {
    await this.authorize(scope);
    const records=(await this.records()).filter(r=>r.employeeId===scope.employeeId&&r.scope.ownerId===scope.ownerId&&r.scope.employeeId===scope.employeeId);
    const budget=await json(path.join(this.root,'.profiles',this.profile+'.sync-budget.json'),{});
    const transferred=budget.day===new Date(this.now()).toISOString().slice(0,10)?budget.bytes||0:0;
    return Promise.all(records.map(async record=>{
      const location=this.locations(scope.employeeId,record.folder.id), receipt=await json(location.receipt,{});
      const stale=receipt.configuration_hash!==hash(JSON.stringify(record.folder));
      const layoutError=this.layoutErrors.get(record.employeeId+'/'+record.folder.id);
      const sourcePending=receipt.status==='current'&&sourceIsPending(record,receipt);
      return {...record.folder,local_path:record.folder.path||location.source,
        status:record.folder.enabled?(layoutError?'blocked':this.jobs.has(scope.employeeId+'/'+record.folder.id)?'syncing':stale||sourcePending?'pending':receipt.status||'pending'):'paused',
        message:layoutError?layoutError.message:stale?'':sourcePending?'Waiting for the configured source to finish syncing.':receipt.message||'',revision:receipt.revision||'',last_synced_at:receipt.last_synced_at||'',transferred_bytes:transferred,
        ...(receipt.conflict_paths?{conflict_paths:receipt.conflict_paths}:{}),...(receipt.auth_challenge_id&&!stale?{auth_challenge_id:receipt.auth_challenge_id}:{}),...(receipt.console_url&&!stale?{console_url:receipt.console_url}:{})};
    }));
  }
  async rebind(scope,folderId,target) {
    const operation=this.queue.catch(()=>{}).then(async()=>{
      const record=await this.shared(scope,folderId);
      if(!this.layout||!record.folder.account_group_id)throw Error('Registered project drive required');
      return this.locked(record,async context=>{
        await this.authorize(scope);
        const result=await this.layout.rebind(record,context.location,target,()=>this.authorize(scope));
        const next={...record,folder:{...record.folder,path:result.source}};
        await atomic(context.location.config,JSON.stringify(next));
        this.onChange?.();
        const key=record.employeeId+'/'+record.folder.id;
        this.projectSources.set(key,result.source);this.layoutErrors.delete(key);
        this.dirty.add(key);
        return result;
      });
    });
    this.queue=operation;
    const result=await operation;
    if(this.timer){await this.refreshWatches(await this.records());this.wake();}
    return result;
  }
  async appliedProjectPath(record) {
    const current=await this.shared(record.scope,record.folder.id);
    if(JSON.stringify(current.folder)!==JSON.stringify(record.folder))return null;
    const location=this.locations(record.employeeId,record.folder.id);
    const receipt=await json(location.receipt,{});
    if(receipt.initializing||!receipt.revision||!receipt.last_synced_at||receipt.conflict_paths?.length||
       receipt.configuration_hash!==hash(JSON.stringify(record.folder)))return null;
    return record.folder.path||location.source;
  }
  async shared(scope,folderId) {
    await this.authorize(scope);
    const record=(await this.records()).find(r=>r.employeeId===scope.employeeId&&r.scope.employeeId===scope.employeeId&&r.scope.ownerId===scope.ownerId&&r.folder.id===folderId&&r.folder.enabled);
    if(!record) throw Error('Source folder is not shared');
    const layoutError=this.layoutErrors.get(record.employeeId+'/'+record.folder.id);
    if(layoutError)throw layoutError;
    return record;
  }
  async scan(record,knownPaths=[]) {
    const folder=record.folder, root=path.resolve(folder.path); let names=[];
    const watch=this.watches.get(record.employeeId+'/'+folder.id);
    const policy=hash(JSON.stringify(folder.excludes??[]));
    const knownSignature=hash(JSON.stringify(knownPaths));
    // Reuse only a snapshot covered by this live watch and unchanged policy.
    // Content reads still pass sourceFile/streamRegular's fresh authority checks.
    const generation=watch?.generation;
    let watchedRoot=false;
    if(watch?.root===root&&watch.policy===policy&&watch.scanKnown===knownSignature&&watch.scanResult) {
      const stat=await fs.lstat(root);
      watchedRoot=stat.isDirectory()&&!stat.isSymbolicLink()&&stat.dev===watch.device&&stat.ino===watch.inode;
      if(watchedRoot&&this.watches.get(record.employeeId+'/'+folder.id)===watch&&watch.generation===generation&&watch.scanGeneration===generation)return watch.scanResult;
    }
    const excludes=await syncExcludes(root,folder.excludes);
    let changedNames=watchedRoot&&!watch.inventoryRequired&&watch.scanLinks&&watch.changedPaths.size?[...watch.changedPaths]:null;
    let deferredFetchHead=false;
    if(changedNames)for(const name of changedNames){
      relative(name);
      if(watch.scanLinks.has(name)){changedNames=null;break;}
      const prefix=name+'/';let low=0,high=watch.scanResult.files.length;
      while(low<high){const middle=(low+high)>>>1;if(watch.scanResult.files[middle].path<prefix)low=middle+1;else high=middle;}
      if(watch.scanResult.files[low]?.path.startsWith(prefix)){changedNames=null;break;}
      try{const stat=await fs.lstat(path.join(root,...name.split('/')));if(stat.isDirectory()||stat.isSymbolicLink()){changedNames=null;break;}}
      catch(error){if(error.code!=='ENOENT')throw error;}
    }
    if(syncEngineTimingEnabled){try{process[Symbol.for('aglit.native-source-loader-performance.v1')]?.profileScan?.();}catch{}}
    const inventoryStarted=syncEngineTimingEnabled?performance.now():0;
    let pathAdmissionMs=0,contentReadMs=0;
    // Git ignores describe version control, not the contents of a synced folder.
    const links=changedNames?watch.scanLinks:new Set();
    // Watch events can name a link target instead of the link. Check each
    // admitted link again through sourceFile without walking unrelated paths.
    if(changedNames)names=[...changedNames,...links];
    else {
      // Stream one directory at a time so a wide tree cannot allocate an
      // unbounded listing and a deep tree cannot exhaust directory handles.
      const directories=[{dir:root,prefix:''}];
      let visited=0;
      while(directories.length){
        const {dir,prefix}=directories.pop();
        for await(const entry of await fs.opendir(dir)){
          if(++visited>MAX_SCAN_ENTRIES)throw Error(SCAN_BUDGET_MESSAGE);
          if(visited%256===0)await pauseScan();
          const name=prefix+entry.name;
          const isDirectory=entry.isDirectory();
          if(ignored(name+(isDirectory?'/':''),excludes))continue;
          relative(name);
          if(isDirectory)directories.push({dir:path.join(dir,entry.name),prefix:name+'/'});
          else if(entry.isFile()||entry.isSymbolicLink()){
            if(entry.isSymbolicLink())links.add(name);
            names.push(name);
          }else throw Error('Unsupported source filesystem entry');
        }
      }
    }
    reportSyncEnginePhase('scan-inventory',inventoryStarted);
    names=[...new Set(changedNames?names:[...names,...knownPaths])];
    if(names.length>MAX_SCAN_ENTRIES)throw Error(SCAN_BUDGET_MESSAGE);
    const changed=new Set(changedNames?names:[]);
    const files=changedNames?watch.scanResult.files.filter(item=>!changed.has(item.path)):[];
    const seen=new Set(files.map(item=>item.path.normalize('NFC').toLowerCase()));
    const sorted=names.sort();
    // Admit at most four paths at a time; content buffers remain strictly serial.
    for(let offset=0;offset<sorted.length;offset+=4) {
      if(offset>0&&offset%128===0)await pauseScan();
      const batchStarted=syncEngineTimingEnabled?performance.now():0;
      const admissions=await Promise.allSettled(sorted.slice(offset,offset+4).map(async name=>{
        if(ignored(name,excludes))return null; relative(name);
        const folded=name.normalize('NFC').toLowerCase(); if(seen.has(folded))throw Error('Folder contains filenames that conflict across operating systems'); seen.add(folded);
        const key=root+'\0'+name,cached=this.cache.get(key);
        // An empty cache still uses the original single, fresh serial guard.
        if(!cached)return {name,key,item:null};
        try {
          const file=await sourceFile(root,name,excludes),stat=await fs.lstat(file);
          if(!stat.isFile()||stat.isSymbolicLink())throw Error('Only regular source files can synchronize');
          const signature=[stat.size,stat.mtimeMs,stat.ctimeMs,stat.ino].join(':');
          // Decide a hit immediately under this path's fresh checks, never from
          // metadata retained across a preceding file's content read.
          return {name,key,item:cached?.signature===signature?cached:null};
        }catch(error){if(error.code==='ENOENT')return null;throw error;}
      }));
      if(syncEngineTimingEnabled)pathAdmissionMs+=performance.now()-batchStarted;
      // Every admitted operation settles before any error escapes this batch.
      for(const result of admissions)if(result.status==='rejected')throw result.reason;
      for(const result of admissions) {
        if(!result.value)continue;
        const {name,key}=result.value;let item=result.value.item;
        if(!item) {
          // A miss may have waited behind another file. Recheck the complete
          // unchanged path authority immediately before its sequential read.
          let file,stat;const pathStarted=syncEngineTimingEnabled?performance.now():0;
          try {file=await sourceFile(root,name,excludes);stat=await fs.lstat(file);}
          catch(error){if(error.code==='ENOENT')continue;throw error;}
          finally{if(syncEngineTimingEnabled)pathAdmissionMs+=performance.now()-pathStarted;}
          if(!stat.isFile()||stat.isSymbolicLink())throw Error('Only regular source files can synchronize');
          const signature=[stat.size,stat.mtimeMs,stat.ctimeMs,stat.ino].join(':');
          const readStarted=syncEngineTimingEnabled?performance.now():0;
          const blocks = [];
          let content;
          try{content=await streamRegular(file, block => { blocks.push(hash(block)); });}
          catch(error){if(!fetchHeadChanged(name,file,error))throw error;deferredFetchHead=true;continue;}
          if(syncEngineTimingEnabled)contentReadMs+=performance.now()-readStarted;
          item={signature,resolved:file,file:{path:name,...content,blocks,executable:(stat.mode&0o111)!==0}};
          this.cache.set(key,item);
        }
        files.push(item.file);
      }
    }
    if(this.cache.size>100000)this.cache.clear();
    if(syncEngineTimingEnabled){
      const counts={scannedFiles:files.length,scannedBytes:files.reduce((total,item)=>total+item.size,0)};
      reportSyncEnginePhase('scan-path-admission',performance.now()-pathAdmissionMs,counts);
      reportSyncEnginePhase('scan-content-read',performance.now()-contentReadMs,counts);
    }
    files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
    const result={files,revision:hash(JSON.stringify(files)),excludes,deferredFetchHead};
    if(!deferredFetchHead&&watch&&this.watches.get(record.employeeId+'/'+folder.id)===watch&&watch.root===root&&watch.policy===policy&&watch.generation===generation) {
      watch.scanResult=result;watch.scanGeneration=generation;watch.scanKnown=knownSignature;watch.scanLinks=links;
      watch.changedPaths.clear();watch.inventoryRequired=false;
    }
    return result;
  }
  async locked(record,action) {
    const key=record.employeeId+'/'+record.folder.id,previous=this.locks.get(key)||Promise.resolve();
    const queuedAt=syncEngineTimingEnabled?performance.now():0;
    const operation=previous.catch(()=>{}).then(async()=>{
      reportSyncEnginePhase('queue-wait',queuedAt);
      const admissionStarted=syncEngineTimingEnabled?performance.now():0;
      const current=await this.shared(record.scope,record.folder.id);
      if(JSON.stringify(current)!==JSON.stringify(record))throw Error('Folder configuration changed');
      reportSyncEnginePhase('lock-admission',admissionStarted);
      const location=this.locations(record.employeeId,record.folder.id);
      let document=this.documents.get(key);
      if(!document){const {FolderDocument}=require('./folder-sync-document.cjs');let bytes;
        const file=path.join(location.state,'document.automerge');
        try{const stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink())throw Error('Invalid synchronized document');bytes=await fs.readFile(file);}catch(error){if(error.code!=='ENOENT')throw error;}
        document=new FolderDocument(bytes);this.documents.set(key,document);
      }
      const receipt=await json(location.receipt,{files:{}});receipt.files=Object.assign(Object.create(null),receipt.files||{});
      const context={document,receipt,location,record,root:record.folder.path||location.source};
      context.excludes=await syncExcludes(context.root,record.folder.excludes);
      if(!syncEngineTimingEnabled)return action(context);
      const workStarted=performance.now();
      try{return await action(context);}finally{reportSyncEnginePhase('locked-work',workStarted);}
    });
    this.locks.set(key,operation);try{return await operation;}finally{if(this.locks.get(key)===operation)this.locks.delete(key);}
  }
  async persist(context) {
    const {document,location}=context;
    const file=path.join(location.state,'document.automerge');
    const heads=document.heads(),previous=this.savedDocuments.get(document);
    const stamp=async()=>{
      try {
        const stat=await fs.lstat(file,{bigint:true});
        return stat.isFile()&&typeof stat.ctimeNs==='bigint'?[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':'):null;
      } catch(error) {if(error.code!=='ENOENT')throw error;return null;}
    };
    // A peer exchange can update its receipt without changing the document.
    // Reuse only the exact file we successfully wrote for these heads.
    if(!previous?.stamp||previous.heads!==heads||previous.stamp!==await stamp()){
      const bytes=document.save();
      const capacity=await fs.statfs(location.state);
      if(capacity.bavail*capacity.bsize<bytes.length+256*1024*1024)throw Error('Insufficient disk headroom for synchronization state');
      await atomic(file,bytes);
      this.savedDocuments.set(document,{heads,stamp:await stamp()});
    }
    await atomic(context.location.receipt,JSON.stringify(context.receipt));
    this.onChange?.();
  }
  async capture(record,context,resolvePaths=[]) {
    const {document,receipt,root}=context;
    receipt.executables??={};
    let phaseStarted=syncEngineTimingEnabled?performance.now():0;
    const member=this.connection?await this.connection(record.scope,record.folder.id):undefined;
    reportSyncEnginePhase('capture-connection',phaseStarted);
    if(receipt.initializing&&receipt.seeded){
      phaseStarted=syncEngineTimingEnabled?performance.now():0;document.update([],member);
      reportSyncEnginePhase('capture-document-update',phaseStarted);
      phaseStarted=syncEngineTimingEnabled?performance.now():0;await this.persist(context);
      reportSyncEnginePhase('capture-persist',phaseStarted);return;
    }
    phaseStarted=syncEngineTimingEnabled?performance.now():0;
    const entries=document.entries(),known=new Map(entries.map(item=>[item.entry.path,item])),changes=[];
    reportSyncEnginePhase('capture-document-entries',phaseStarted);
    phaseStarted=syncEngineTimingEnabled?performance.now():0;
    const scan=await this.scan({...record,folder:{...record.folder,path:root}},[...known.keys(),...Object.keys(receipt.files)]),present=new Set();
    context.excludes=scan.excludes;
    reportSyncEnginePhase('capture-scan',phaseStarted);
    phaseStarted=syncEngineTimingEnabled?performance.now():0;
    const resolution=new Set(resolvePaths);for(const name of resolution){relative(name);if(!known.has(name)||(!known.get(name).versions.length&&!receipt.conflict_paths?.includes(name)))throw Error('Path has no unresolved conflict: '+name);}
    const canDeferFetchHead=!receipt.initializing&&!resolution.has(FETCH_HEAD_PATH);
    let deferredFetchHead=scan.deferredFetchHead;
    if(deferredFetchHead){
      if(!canDeferFetchHead)throw new SourceChangedError('Local file changed while capturing: '+FETCH_HEAD_PATH);
      present.add(FETCH_HEAD_PATH);
    }
    for(const item of scan.files){present.add(item.path);const prior=known.get(item.path);
      // Windows cannot observe Unix executable bits; retain the replicated value.
      if(process.platform==='win32'&&prior)item.executable=prior.entry.executable;
      const baselineMode=receipt.executables[item.path];
      const modeChanged=process.platform!=='win32'&&baselineMode!==undefined&&baselineMode!==item.executable;
      if(baselineMode===undefined)receipt.executables[item.path]=item.executable;
      if(!receipt.initializing){
        if(prior?.versions.length&&!resolution.has(item.path))continue;
        if(!resolution.has(item.path)&&receipt.files[item.path]===item.hash&&prior&&(prior.entry.deleted||!modeChanged))continue;
        // A pending remote replacement has not reached disk yet. A local chmod
        // changes only its metadata; it must not republish the old file bytes.
        if(!resolution.has(item.path)&&receipt.files[item.path]===item.hash&&prior&&!prior.entry.deleted&&modeChanged&&prior.entry.hash!==item.hash){
          changes.push({entry:{...prior.entry,executable:item.executable},bytes:null});
          receipt.executables[item.path]=item.executable;continue;
        }
        if(!resolution.has(item.path)&&!Object.hasOwn(receipt.files,item.path)&&prior&&!prior.versions.length&&prior.entry.hash===item.hash){receipt.files[item.path]=item.hash;continue;}
      }
      let file=path.join(root,...item.path.split('/'));
      try {
        file=await sourceFile(root,item.path,context.excludes??record.folder.excludes);
        const content=await streamRegular(file,async(block,index)=>{
          if(hash(block)!==item.blocks[index])throw new SourceChangedError('Local file changed while capturing: '+item.path,file);
          await this.storeBlock(context,block);
        });
        if(content.hash!==item.hash||content.size!==item.size)throw new SourceChangedError('Local file changed while capturing: '+item.path,file);
      } catch(error) {
        if(!canDeferFetchHead||!fetchHeadChanged(item.path,file,error))throw error;
        deferredFetchHead=true;continue;
      }
      // A copied existing folder joins as a writer; its first local files are
      // genuine CRDT changes, rather than disposable initial replica contents.
      if(!receipt.initializing||receipt.import_local_files)changes.push({entry:{...item,deleted:false},bytes:null});receipt.files[item.path]=item.hash;receipt.executables[item.path]=item.executable;
    }
    if(!receipt.initializing)for(const name of new Set([...Object.keys(receipt.files),...resolution])){
      if(present.has(name)||ignored(name,context.excludes??record.folder.excludes))continue;const prior=known.get(name);
      if(prior?.versions.length&&!resolution.has(name))continue;
      if(name===FETCH_HEAD_PATH){
        // A Git fetch can recreate this file while the rest of the scan runs.
        try {
          await sourceFile(root,name,context.excludes);
          if(!canDeferFetchHead)throw Error('Local file changed while capturing: '+name);
          deferredFetchHead=true;continue;
        } catch(error){if(error.code!=='ENOENT')throw error;}
      }
      changes.push({entry:{path:name,size:0,hash:'',blocks:[],executable:false,deleted:true},bytes:null});delete receipt.files[name];delete receipt.executables[name];
    }
    if(deferredFetchHead) {
      // Keep the previously published entry and retry the same path from fresh bytes.
      receipt.fetch_head_capture_pending=true;
      this.cache.delete(root+'\0'+FETCH_HEAD_PATH);
      const watch=this.watches.get(record.employeeId+'/'+record.folder.id);
      if(watch)watch.scanResult=null;
    } else delete receipt.fetch_head_capture_pending;
    if(receipt.initializing)receipt.seeded=true;
    reportSyncEnginePhase('capture-changed-files',phaseStarted);
    phaseStarted=syncEngineTimingEnabled?performance.now():0;document.update(changes,member);
    reportSyncEnginePhase('capture-document-update',phaseStarted);
    phaseStarted=syncEngineTimingEnabled?performance.now():0;await this.persist(context);
    reportSyncEnginePhase('capture-persist',phaseStarted);
  }
  async storeBlock(context,bytes) {
    if(bytes.length>BLOCK)throw Error('Invalid synchronized block size');
    const digest=hash(bytes),file=path.join(context.location.blocks,digest);
    await directory(context.location.blocks);
    const cache=file;
    if(!this.availableBlocks.has(cache)){
      try{const old=await streamRegular(file);if(old.hash!==digest)throw Error('Stored block integrity check failed');}
      catch(error){if(error.code!=='ENOENT')throw error;await atomic(file,bytes);}
      this.availableBlocks.add(cache);
    }
    return digest;
  }
  async readBlock(context,digest) {
    if(!/^[a-f0-9]{64}$/.test(digest))throw Error('Invalid block identity');
    const file=path.join(context.location.blocks,digest);
    try{const bytes=(await readRegular(file)).bytes;if(bytes.length>BLOCK||hash(bytes)!==digest)throw Error('Stored block integrity check failed');this.availableBlocks.add(file);return bytes;}
    catch(error){if(error.code!=='ENOENT')throw error;this.availableBlocks.delete(file);}
    const legacy=context.document.block(digest);
    if(legacy){await this.storeBlock(context,legacy);return legacy;}
    // Block caches are disposable. Rehydrate only a complete manifest-matching
    // local file; stale or partially received files cannot supply source bytes.
    const signature=context.document.heads();let sources=this.blockSources.get(context.location.blocks);
    if(sources?.signature!==signature){
      const entries=new Map();
      for(const {entry,versions}of context.document.entries())for(const version of [entry,...versions]){
        if(version.deleted)continue;
        version.blocks.forEach((block,index)=>{const candidates=entries.get(block)||[];candidates.push({entry:version,index});entries.set(block,candidates);});
      }
      sources={signature,entries};this.blockSources.set(context.location.blocks,sources);
    }
    for(const {entry,index}of sources.entries.get(digest)||[]){
      try{
        const record=context.record;
        if(ignored(entry.path,context.excludes??record.folder.excludes))continue;
        const file = await sourceFile(context.root,entry.path,context.excludes??record.folder.excludes);
        let valid = true;
        const content = await streamRegular(file, (block, part) => {
          if (hash(block) !== entry.blocks[part]) valid = false;
        });
        if (!valid || content.size !== entry.size || content.hash !== entry.hash) continue;
        let requested;
        const restored = await streamRegular(file, async (block, part) => {
          if (hash(block) !== entry.blocks[part]) throw Error('Source changed during block recovery');
          await this.storeBlock(context,block);
          if (part === index) requested = Buffer.from(block);
        });
        if (restored.size === entry.size && restored.hash === entry.hash && requested) return requested;
      }catch(error){if(error.code!=='ENOENT')throw error;}
    }
    return null;
  }
  async emptySeedBlockIndex(context) {
    if(!context.receipt.initializing||!context.receipt.seeded)return null;
    if((await fs.readdir(context.root)).length)return null;
    // Only cache absence, never trust a filename as verified content. A file
    // arriving after this snapshot can simply be requested again next round.
    return new Set(await fs.readdir(context.location.blocks));
  }
  async configPolicy(record,context) {
    const missing=[],items=[];
    for(const name of ['.aglitignore','.aglit-config']) {
      const item=context.document.entry(name);
      if(!item)continue;
      if(item.versions.length)throw Error('Resolve the '+name+' conflict before synchronizing project content');
      if(item.entry.deleted)continue;
      if(item.entry.size>65536)throw Error(name+' exceeds 64 KB');
      const chunks=[];
      for(const digest of item.entry.blocks){
        const block=await this.readBlock(context,digest);
        if(block)chunks.push(block);
        else missing.push(digest);
      }
      items.push({entry:item.entry,chunks});
    }
    if(missing.length)return [...new Set(missing)];
    context.excludes=[...record.folder.excludes];
    for(const {entry,chunks} of items){
      if(chunks.some((block,index)=>block.length!==Math.min(BLOCK,entry.size-index*BLOCK)))throw Error('Synchronized block unavailable');
      const bytes=Buffer.concat(chunks);
      if(bytes.length!==entry.size||hash(bytes)!==entry.hash)throw Error('Synchronized file integrity check failed');
      const text=bytes.toString('utf8');
      context.excludes.push(...(entry.path==='.aglitignore'?text.split(/\r?\n/):projectSyncExcludes(JSON.parse(text),process.platform)));
    }
    return [];
  }
  async missingBlock(record,context) {
    const configBlocks=await this.configPolicy(record,context);
    if(configBlocks.length)return configBlocks[0];
    const index=await this.emptySeedBlockIndex(context);
    return this.missingContentBlock(record,context,index);
  }
  async missingContentBlock(record,context,index) {
    const signature=context.document.heads()+'\0'+JSON.stringify(context.excludes??record.folder.excludes);
    let needed=this.neededBlocks.get(context.location.blocks);
    if(needed?.signature!==signature){
      const hashes=new Set();
      for(const {entry,versions}of context.document.entries()){
        if(ignored(entry.path,context.excludes??record.folder.excludes))continue;
        for(const version of [entry,...versions])if(!version.deleted)for(const digest of version.blocks)hashes.add(digest);
      }
      needed={signature,hashes:[...hashes],cursor:0};this.neededBlocks.set(context.location.blocks,needed);
    }
    while(needed.cursor<needed.hashes.length){
      const digest=needed.hashes[needed.cursor];
      if(!this.availableBlocks.has(path.join(context.location.blocks,digest))&&((index&&!index.has(digest)&&!context.document.block(digest))||!await this.readBlock(context,digest)))return digest;
      needed.cursor++;
    }
    return null;
  }
  async missingBlocks(record,context) {
    // Learn the shared policy before requesting any platform-specific payload.
    const configBlocks=await this.configPolicy(record,context);
    if(configBlocks.length)return configBlocks;
    const index=await this.emptySeedBlockIndex(context);
    if(!await this.missingContentBlock(record,context,index))return [];
    const needed=this.neededBlocks.get(context.location.blocks),result=[];
    for(let i=needed.cursor;i<needed.hashes.length&&result.length<256;i++){
      const digest=needed.hashes[i];
      if(!this.availableBlocks.has(path.join(context.location.blocks,digest))&&((index&&!index.has(digest)&&!context.document.block(digest))||!await this.readBlock(context,digest)))result.push(digest);
    }
    return result;
  }
  async wireBlocks(context,wanted=[]) {
    if(!Array.isArray(wanted)||wanted.length>256||new Set(wanted).size!==wanted.length)throw Error('Invalid requested blocks');
    const result=[];let size=0;
    // A multi-peer replica may know a manifest before it owns every block.
    // Missing blocks must not abort the metadata exchange or other available data.
    // Leave room in the 512 KiB decoded frame for a 128 KiB sync message
    // encoded as base64, the requested digests, and JSON framing.
    const maxEncodedBlockBatchBytes=320*1024;
    for(const digest of wanted){const block=await this.wireBlock(context,digest);if(!block)continue;
      const length=Buffer.byteLength(JSON.stringify(block))+1;
      if(size+length>maxEncodedBlockBatchBytes)break;size+=length;result.push(block);
    }
    return result;
  }
  blockBytes(blocks=[]) {
    if(!Array.isArray(blocks)||blocks.length>256)throw Error('Invalid block batch');
    const bytes=blocks.reduce((n,b)=>n+(typeof b?.data==='string'?Buffer.from(b.data,'base64').length:Infinity),0);
    if(bytes>1024*1024)throw Error('File block batch exceeds frame allowance');return bytes;
  }
  async acceptBlocks(context,blocks=[],expected=[]) {
    this.blockBytes(blocks);const seen=new Set();
    for(const block of blocks){if(seen.has(block.hash)||!expected.includes(block.hash))throw Error('Unrequested file block');
      seen.add(block.hash);await this.acceptBlock(context,block,block.hash);}
  }
  async wireBlock(context,digest) {
    const bytes=await this.readBlock(context,digest);if(!bytes)return null;
    const compressed=deflateRawSync(bytes),use=compressed.length<bytes.length;
    return {hash:digest,encoding:use?'deflate':'raw',data:(use?compressed:bytes).toString('base64')};
  }
  async acceptBlock(context,block,expected) {
    if(!block||block.hash!==expected||!['raw','deflate'].includes(block.encoding)||typeof block.data!=='string'||block.data.length>87400)throw Error('Unrequested or invalid file block');
    const wire=Buffer.from(block.data,'base64');if(wire.toString('base64')!==block.data)throw Error('Invalid file block');
    const bytes=block.encoding==='deflate'?inflateRawSync(wire,{maxOutputLength:BLOCK}):wire;
    if(bytes.length>BLOCK||hash(bytes)!==expected)throw Error('Synchronized block integrity check failed');
    await this.storeBlock(context,bytes);
  }
  async writeVersion(context, entry, handle) {
    const digest = crypto.createHash('sha256');
    let size = 0;
    for (const id of entry.blocks) {
      const block = await this.readBlock(context,id);
      if (!block || block.length !== Math.min(BLOCK,entry.size-size)) throw Error('Synchronized block unavailable');
      digest.update(block);
      await handle.writeFile(block);
      size += block.length;
    }
    if (size !== entry.size || digest.digest('hex') !== entry.hash) throw Error('Synchronized file integrity check failed');
  }
  async recover(context,name,entry,localFile) {
    if (!entry || entry.deleted) return;
    const target=path.join(context.location.recovery,hash(name+'\0'+entry.hash),...name.split('/'));
    try{await fs.access(target);return;}catch(error){if(error.code!=='ENOENT')throw error;}
    const capacity=await fs.statfs(context.location.recovery);
    if(capacity.bavail*capacity.bsize<entry.size+256*1024*1024)throw Error('Insufficient disk headroom for recovery');
    await atomicStream(target,async handle => {
      if (!localFile) return this.writeVersion(context,entry,handle);
      const content = await streamRegular(localFile,block => handle.writeFile(block));
      if (content.hash !== entry.hash || content.size !== entry.size) throw Error('Source changed during recovery; retrying later');
    });
    context.receipt.recovery_bytes=(context.receipt.recovery_bytes||0)+entry.size;
  }
  async apply(record,context,initial=false) {
    context.receipt.executables??={};
    if(context.receipt.initializing&&!initial){
      context.receipt.status='pending';context.receipt.message='Receiving the initial source snapshot.';await this.persist(context);return;
    }
    if(await this.missingBlock(record,context)){
      context.receipt.status='pending';context.receipt.message='Downloading file blocks.';context.receipt.configuration_hash=hash(JSON.stringify(record.folder));
      await this.persist(context);return;
    }
    const {document,receipt,root}=context;
    const watchKey=record.employeeId+'/'+record.folder.id;
    const watch=this.watches.get(watchKey),generation=watch?.generation,heads=document.heads();
    const watchCurrent=()=>watch?.generation===generation&&this.watches.get(watchKey)===watch;
    const excludes=context.excludes??record.folder.excludes;
    const matchingWatch=!initial&&!receipt.initializing&&watch?.root===root&&watch.signature===hash(JSON.stringify(record));
    const matchingScan=matchingWatch&&watch.scanGeneration===generation&&watch.scanResult?.excludes&&isDeepStrictEqual(watch.scanResult.excludes,excludes);
    let unchanged=matchingWatch&&watch.appliedGeneration===generation&&watch.appliedHeads===heads;
    let scannedFiles;
    if(unchanged||matchingScan){
      const stat=await fs.lstat(root);
      const valid=stat.isDirectory()&&!stat.isSymbolicLink()&&stat.dev===watch.device&&stat.ino===watch.inode&&watchCurrent();
      unchanged=unchanged&&valid;
      if(valid&&matchingScan&&!unchanged)scannedFiles=new Map(watch.scanResult.files.map(file=>[file.path,file]));
    }
    // An unchanged manifest under the same live filesystem generation needs no
    // path walk. Receipt and peer-confirmation updates still run below.
    const entries=unchanged?[]:document.entries(),folded=new Map(),conflicts=unchanged?[...(receipt.conflict_paths||[])]:[];
    if(initial&&!receipt.import_local_files){
      const known=new Set(entries.map(item=>item.entry.path));
      for(const name of Object.keys(receipt.files))if(!known.has(name))entries.push({entry:{path:name,size:0,hash:'',blocks:[],executable:false,deleted:true},versions:[]});
    }
    const priorNames=new Map(entries.length?Object.entries(receipt.files).map(([name,value])=>[name.normalize('NFC').toLowerCase(),{name,hash:value}]):[]);
    for(const {entry}of entries){relative(entry.path);if(ignored(entry.path,context.excludes??record.folder.excludes)||entry.deleted)continue;
      const normalized=entry.path.normalize('NFC').toLowerCase();if(folded.has(normalized)&&folded.get(normalized)!==entry.path)throw Error('Names conflict across operating systems');folded.set(normalized,entry.path);
    }
    for(const {entry,versions}of entries){const name=entry.path;relative(name);if(ignored(name,context.excludes??record.folder.excludes))continue;
      if(name===FETCH_HEAD_PATH&&receipt.fetch_head_capture_pending)continue;
      if(versions.length){for(const version of versions)await this.recover(context,name,version);conflicts.push(name);continue;}
      const alias=folded.get(name.normalize('NFC').toLowerCase());
      if(entry.deleted&&alias&&alias!==name){delete receipt.files[name];delete receipt.executables[name];continue;}
      // Leave an already applied regular file alone when the live watch still
      // covers the scan that verified it. Links and all writes need fresh guards.
      if(scannedFiles&&watchCurrent()&&!watch.scanLinks?.has(name)&&!entry.deleted&&receipt.files[name]===entry.hash){
        const scanned=scannedFiles.get(name),cached=this.cache.get(root+'\0'+name);
        if(scanned&&cached?.file===scanned&&cached.resolved===path.join(root,...name.split('/'))&&
          scanned.hash===entry.hash&&scanned.executable===entry.executable)continue;
      }
      // A source checkout keeps its internal links. Replicas materialize their
      // contents, but remote edits must never replace a link or write its target.
      if(record.folder.role==='share'){
        let linked;
        try{linked=await sourceFile(root,name,context.excludes??record.folder.excludes);}catch(error){if(error.code!=='ENOENT')throw error;}
        if(linked&&linked!==path.join(root,...name.split('/'))){
          const actual=(await streamRegular(linked)).hash;
          if(!entry.deleted&&actual===entry.hash)receipt.files[name]=entry.hash;
          else{await this.recover(context,name,entry);conflicts.push(name);}
          continue;
        }
      }
      // The scan already hashed this exact inode/version. Revalidate its stat before
      // skipping an unchanged path; changed files still take the guarded write path.
      if(!entry.deleted&&receipt.files[name]===entry.hash){
        const cached=this.cache.get(root+'\0'+name);
        if(cached?.file.hash===entry.hash&&cached.file.executable===entry.executable){
          try{const stat=await fs.lstat(path.join(root,...name.split('/')));
            if(stat.isFile()&&!stat.isSymbolicLink()&&cached.signature===[stat.size,stat.mtimeMs,stat.ctimeMs,stat.ino].join(':'))continue;
          }catch(error){if(error.code!=='ENOENT')throw error;}
        }
      }
      // A remote write can precede its native watch callback. Invalidate before
      // entering any path that may create parents or replace local content.
      const writeWatch=this.watches.get(record.employeeId+'/'+record.folder.id);
      if(writeWatch){writeWatch.generation++;writeWatch.scanResult=null;}
      const file=await safeFile(root,name,true);let old=null;
      try{old=await streamRegular(file);}catch(error){if(error.code!=='ENOENT')throw error;}
      const actual=old?.hash??null;let expected=receipt.files[name]??null,renameFrom;
      const prior=priorNames.get(name.normalize('NFC').toLowerCase());
      if(!entry.deleted&&old!==null&&prior&&prior.name!==name){
        try{const previous=await safeFile(root,prior.name),a=await fs.lstat(previous),b=await fs.lstat(file);
          if(a.dev===b.dev&&a.ino===b.ino){expected=prior.hash;renameFrom=previous;}}
        catch(error){if(error.code!=='ENOENT')throw error;}
      }
      // A native reload can leave the file installed before its receipt commits.
      // Adopt only the exact intended contents and mode, without rewriting it.
      if(actual!==expected){
        if(entry.deleted&&actual===null){delete receipt.files[name];delete receipt.executables[name];continue;}
        if(!entry.deleted&&!renameFrom&&actual===entry.hash){
          const current=await fs.lstat(file);
          if(current.isFile()&&(process.platform==='win32'||Boolean(current.mode&0o111)===entry.executable)){
            receipt.files[name]=entry.hash;receipt.executables[name]=entry.executable;continue;
          }
        }
        conflicts.push(name);continue;
      }
      if(entry.deleted){if(old!==null){if(JSON.stringify(await this.shared(record.scope,record.folder.id))!==JSON.stringify(record))throw Error('Folder configuration changed');await this.recover(context,name,old,file);
        if((await streamRegular(await safeFile(root,name))).hash!==actual){conflicts.push(name);continue;}
        await fs.unlink(file);}delete receipt.files[name];delete receipt.executables[name];continue;}
      if (actual !== entry.hash) {
        const capacity = await fs.statfs(root);
        if (capacity.bavail * capacity.bsize < entry.size + (old?.size ?? 0) + 256*1024*1024)
          throw Error('Insufficient disk headroom');
        if(JSON.stringify(await this.shared(record.scope,record.folder.id))!==JSON.stringify(record))throw Error('Folder configuration changed');
        await this.recover(context,name,old,file);
        const replaced = await atomicStream(file,handle => this.writeVersion(context,entry,handle),async () => {
          if(JSON.stringify(await this.shared(record.scope,record.folder.id))!==JSON.stringify(record))throw Error('Folder configuration changed');
          let current = null;
          try { current = (await streamRegular(await safeFile(root,name))).hash; }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
          return current === actual;
        }, entry.executable ? 0o700 : 0o600);
        if (!replaced) { conflicts.push(name); continue; }
      }
      if(renameFrom){await fs.rename(renameFrom,file);delete receipt.files[prior.name];delete receipt.executables[prior.name];}
      if(process.platform!=='win32'){const mode=(await fs.stat(file)).mode;
        if(((mode&0o111)!==0)!==entry.executable)await fs.chmod(file,entry.executable?(mode&0o777)|0o100:(mode&0o777)&~0o111);
      }
      receipt.files[name]=entry.hash;receipt.executables[name]=entry.executable;
    }
    if(initial){delete receipt.initializing;delete receipt.seeded;delete receipt.import_local_files;}
    const awaitingSource=sourceIsPending(record,receipt);
    receipt.conflict_paths=[...new Set(conflicts)];receipt.status=conflicts.length?'conflict':awaitingSource||receipt.fetch_head_capture_pending?'pending':'current';
    receipt.message=conflicts.length?'Concurrent versions retained in recovery. Explicitly resolve using the intended files.':awaitingSource?'Waiting for the configured source to finish syncing.':receipt.fetch_head_capture_pending?'Retrying a Git file that changed during synchronization.':'';
    receipt.revision=document.heads();receipt.configuration_hash=hash(JSON.stringify(record.folder));
    receipt.last_synced_at=record.folder.source?([receipt.source_confirmed_at,record.folder.account_group_id&&receipt.peer_confirmed_at].filter(Boolean).sort().at(-1)||''):new Date(this.now()).toISOString();
    await this.persist(context);
    if(watch&&this.watches.get(record.employeeId+'/'+record.folder.id)===watch){watch.appliedGeneration=generation;watch.appliedHeads=heads;}
  }
  async reserve(bytes,request=false) {
    if(!Number.isInteger(bytes)||bytes<0||bytes>2*1024*1024)throw Error('Invalid transfer allowance');
    const operation=this.budgetQueue.catch(()=>{}).then(async()=>{
      const file=path.join(this.root,'.profiles',this.profile+'.sync-budget.json'),day=new Date(this.now()).toISOString().slice(0,10);
      let budget=await json(file,{day,bytes:0});if(budget.day!==day)budget={day,bytes:0};
      budget.bytes+=bytes;budget.requests=(budget.requests||0)+(request?1:0);await atomic(file,JSON.stringify(budget));
    });this.budgetQueue=operation;await operation;
  }
  async exchange(scope,input,sender) {
    if(this.updatePauseUntil>this.now())throw Error('Native update draining synchronization; retry later');
    const record=await this.shared(scope,input.folder_id);
    const verifiedSender=typeof sender==='string'&&/^[a-f0-9]{64}$/.test(sender);
    // One durable exchange per authenticated sender and configured replica.
    const dir=path.join(this.locations(scope.employeeId,input.folder_id).state,'transfers','receive-'+hash(JSON.stringify([this.profile,scope,sender])));
    if(!verifiedSender)return this.exchangeFrame(scope,input,sender,record);
    if(this.checkpointWriters.has(dir))throw Error('Synchronization session is busy');
    this.checkpointWriters.add(dir);
    try{return await this.exchangeFrame(scope,input,sender,record,dir);}
    finally{this.checkpointWriters.delete(dir);}
  }
  async exchangeFrame(scope,input,sender,record,dir) {
    const now=this.now();
    const verifiedSender=typeof sender==='string'&&/^[a-f0-9]{64}$/.test(sender);
    const bytes=Buffer.from(input.data,'base64');
    if(bytes.toString('base64')!==input.data||bytes.length>128*1024)throw Error('Synchronization message exceeds limits');
    for(const [key,session]of this.sessions)if(!session.busy&&!session.initializing&&session.expires<now)this.sessions.delete(key);
    const binding=JSON.stringify([scope.ownerId,scope.employeeId,scope.employeeId,input.folder_id,input.session_id]);
    let session=this.sessions.get(binding);
    const config=hash(JSON.stringify(record));
    if(!session&&verifiedSender&&(input.offset===0||input.frame_index!==undefined)&&this.sessions.size>=MAX_RECEIVER_SESSIONS){
      let oldest;
      for(const [key,candidate] of this.sessions){
        if(candidate.busy||candidate.initializing)continue;
        // A numbered stream can immediately reload its last acknowledged frame.
        // Legacy peers still need their in-memory state until they stall.
        const resumable=candidate.frameIndex>0&&candidate.checkpointDir;
        const lastCompleted=candidate.expires-RECEIVER_SESSION_TTL_MS;
        if(!resumable&&now-lastCompleted<STALLED_RECEIVER_MS)continue;
        if(!oldest||candidate.expires<oldest.expires)oldest={key,expires:candidate.expires};
      }
      if(oldest)this.sessions.delete(oldest.key);
    }
    if(input.frame_index!==undefined){
      if(!dir||!Number.isSafeInteger(input.frame_index)||input.frame_index<1)throw Error('Invalid synchronization frame number');
      if(!session) {
        if(this.sessions.size>=MAX_RECEIVER_SESSIONS)throw Error('Synchronization receiver is at capacity; retry later');
        session=await readCheckpoint(dir);
        if(this.sessions.size>=MAX_RECEIVER_SESSIONS)throw Error('Synchronization receiver is at capacity; retry later');
      }
      if(!session||session.sessionId!==input.session_id||session.config!==config||session.sender!==sender)
        return {data:'',complete:true,idle:false,restart_required:true};
      this.sessions.set(binding,session);
      if(session.frameIndex===input.frame_index){
        if(session.lastDigest!==hash(JSON.stringify(input)))throw Error('Synchronization replay differs');
        return session.lastResponse;
      }
      if(session.frameIndex+1!==input.frame_index)throw Error('Unexpected synchronization frame number');
    }
    if(dir&&input.frame_index===undefined&&!session){
      for(const [key,active] of this.sessions)
        if(active.checkpointDir===dir)this.sessions.delete(key);
    }
    if(input.replaces_session_id!==undefined){
      if(!verifiedSender||input.offset!==0||input.replaces_session_id!==input.session_id)throw Error('Verified synchronization session reset required');
      if(session){
        if(session.sender!==sender)throw Error('Synchronization session belongs to another connection');
        if(session.busy||session.initializing)throw Error('Synchronization session is busy');
        // The sender knows its own persisted UUID. Only that inactive stream is
        // reset; document changes and received blocks are already durable.
        this.sessions.delete(binding);session=undefined;
      }
    }
    if(session&&session.sender&&session.sender!==sender)throw Error('Synchronization session belongs to another connection');
    if(!session){
      if(this.sessions.size>=MAX_RECEIVER_SESSIONS||input.offset!==0){
        if(syncEngineTimingEnabled)try{reportSyncEnginePhase('exchange-session-rejected',performance.now(),{receiverSessions:this.sessions.size,nonzeroOffset:input.offset===0?0:1});}catch{} // Diagnostics cannot replace the original rejection.
        throw Error(input.offset!==0?'Synchronization resume offset has no active session; retry from zero':'Synchronization receiver is at capacity; retry later');
      }
      session={sender,state:null,incoming:[],size:0,outgoing:null,offset:0,expires:now+RECEIVER_SESSION_TTL_MS,busy:false,initializing:true,wantBlock:[]};this.sessions.set(binding,session);
      try{await this.locked(record,async context=>{await this.capture(record,context);session.state=context.document.initSync();});}
      catch(error){this.sessions.delete(binding);throw error;}finally{session.initializing=false;}
    }
    if(session.busy||session.initializing)throw Error('Synchronization session is busy');session.busy=true;
    try{
      if(session.size!==input.offset)throw Error('Synchronization message offset changed');
      if(!Number.isSafeInteger(session.size+bytes.length))throw Error('Synchronization message exceeds limits');
      await this.reserve(bytes.length+this.blockBytes(input.blocks),true);
      if(bytes.length)session.incoming.push(bytes);session.size+=bytes.length;
      const response=await this.locked(record,async context=>{
        await this.acceptBlocks(context,input.blocks,session.wantBlock);
        if(input.complete){
          if(session.size){await this.capture(record,context);session.state=context.document.receive(session.state,Buffer.concat(session.incoming));await this.apply(record,context);}
          session.incoming=[];session.size=0;
        }
        session.wantBlock=await this.missingBlocks(record,context);
        if(input.blocks?.length&&!session.wantBlock.length)await this.apply(record,context);
        if(!session.outgoing&&!session.size){const generated=context.document.generate(session.state);session.state=generated[0];session.outgoing=generated[1];session.offset=0;}
        const data=session.outgoing?Buffer.from(session.outgoing.subarray(session.offset,session.offset+128*1024)):Buffer.alloc(0);
        session.offset+=data.length;const complete=!session.outgoing||session.offset===session.outgoing.length;
        if(complete){session.outgoing=null;session.offset=0;}
        const blocks=await this.wireBlocks(context,input.want_blocks);
        await this.reserve(data.length+this.blockBytes(blocks));
        return {data:data.toString('base64'),complete,idle:data.length===0&&!session.size&&!session.wantBlock.length&&!blocks.length,
          want_blocks:session.wantBlock,blocks};
      });
      session.expires=this.now()+RECEIVER_SESSION_TTL_MS;
      // The first ordinary reply advertises numbered frames. Older senders
      // keep using the original in-memory protocol.
      if(dir&&(session.frameIndex===undefined||input.frame_index!==undefined)){
        response.frame_index=input.frame_index??0;
        Object.assign(session,{checkpointDir:dir,sessionId:input.session_id,config,frameIndex:response.frame_index,
          lastDigest:hash(JSON.stringify(input)),lastResponse:response});
        await writeCheckpoint(dir,session);
      }
      if(response.idle&&input.complete)this.sessions.delete(binding);return response;
    }catch(error){this.sessions.delete(binding);throw error;}finally{session.busy=false;}
  }
  async synchronize(record,peer,authentication) {
    const binding=outboundBinding(record,peer);
    const sessionKey=hash(binding);
    const dir=path.join(this.locations(record.employeeId,record.folder.id).state,'transfers','send-'+sessionKey);
    const config=hash(JSON.stringify(record));
    const now=this.now();
    for(const [key,item]of this.outbound)if(item.pausedAt!==undefined&&item.expires<now)this.outbound.delete(key);
    let held=this.outbound.get(binding);
    if(held&&held.config!==config){this.outbound.delete(binding);held=undefined;}
    if(!held){
      if(this.outbound.size+this.openingOutbound>=MAX_OUTBOUND_SESSIONS){
        let stalled;
        for(const [key,item]of this.outbound){
          // After a numbered request is acknowledged, its saved frame can replay the reply.
          const resumable=item.frameIndex>1;
          if(item.pausedAt===undefined||!resumable&&now-item.pausedAt<STALLED_RECEIVER_MS)continue;
          if(!stalled||item.pausedAt<stalled.pausedAt)stalled={key,pausedAt:item.pausedAt};
        }
        if(!stalled)throw Error('Four partial peer transfers are already active');
        // Verified file blocks and the stream ID are durable. An abandoned partial
        // message can restart through the existing verified session reset.
        this.outbound.delete(stalled.key);
      }
      this.openingOutbound++;
      try{
        await this.locked(record,async context=>{
          held=await readCheckpoint(dir);
          if(held?.config===config){
            if(held.frameIndex===undefined)held.replacesSessionId=held.sessionId;
            return;
          }
          // Older versions recorded just a stream UUID in the folder receipt.
          const previous=context.receipt.peer_sessions?.[sessionKey];
          if(previous!==undefined&&!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(previous))throw Error('Invalid synchronization session receipt');
          const [state,outgoing]=context.document.generate(context.document.initSync());
          held={config,sessionId:previous??crypto.randomUUID(),replacesSessionId:previous,state,outgoing,
            offset:0,incoming:[],received:0,peerWant:[],expires:this.now()+RECEIVER_SESSION_TTL_MS};
          await writeCheckpoint(dir,held);
        });
        this.outbound.set(binding,held);
      }finally{this.openingOutbound--;}
    }
    delete held.pausedAt;
    const deadline=this.now()+5000;
    try{for(;;){
      if(this.closed)throw Error('Synchronization stopped');
      if(this.now()>=deadline){
        held.pausedAt=this.now();
        held.expires=held.pausedAt+RECEIVER_SESSION_TTL_MS;
        return true;
      }
      const {outgoing,offset}=held;
      const data=outgoing?Buffer.from(outgoing.subarray(offset,offset+128*1024)):Buffer.alloc(0),complete=!outgoing||offset+data.length===outgoing.length;
      const transfer=held.pending??await this.locked(record,async context=>({want:await this.missingBlocks(record,context),blocks:await this.wireBlocks(context,held.peerWant)}));
      if(held.frameIndex!==undefined&&!held.pending){
        held.pending=transfer;
        await writeCheckpoint(dir,held);
      }
      await this.reserve(data.length+this.blockBytes(transfer.blocks),true);
      if(JSON.stringify(await this.shared(record.scope,record.folder.id))!==JSON.stringify(record))throw Error('Folder configuration changed');
      const requestStarted=syncEngineTimingEnabled?performance.now():0;
      const requestCounts={requestedBlocks:transfer.want.length,sentBlocks:transfer.blocks.length};
      reportSyncEnginePhase('request-started',requestStarted,requestCounts);
      let response;
      try{response=await this.request({...record,folder:{...record.folder,source:peer}},'exchange',
        {folder_id:peer.folder_id,session_id:held.sessionId,...(held.frameIndex===undefined?{}:{frame_index:held.frameIndex}),...(held.replacesSessionId?{replaces_session_id:held.replacesSessionId}:{}),offset,data:data.toString('base64'),complete,
          want_blocks:transfer.want,blocks:transfer.blocks},authentication);}
      finally{reportSyncEnginePhase('request',requestStarted,requestCounts);}
      if(typeof response.data!=='string'||typeof response.complete!=='boolean'||typeof response.idle!=='boolean'||response.data.length>174764||
        response.want_blocks!==undefined&&(!Array.isArray(response.want_blocks)||response.want_blocks.length>256||response.want_blocks.some(h=>!/^[a-f0-9]{64}$/.test(h))))throw Error('Invalid synchronization response');
      if(response.restart_required===true&&held.frameIndex!==undefined){
        await fs.rm(dir,{recursive:true,force:true});
        throw Error('Peer synchronization checkpoint changed; restarting the handshake');
      }
      if(held.frameIndex!==undefined&&response.frame_index!==held.frameIndex)throw Error('Unexpected synchronization frame acknowledgement');
      held.replacesSessionId=undefined;
      const bytes=Buffer.from(response.data,'base64');if(bytes.toString('base64')!==response.data||bytes.length>128*1024||!Number.isSafeInteger(held.received+bytes.length))throw Error('Invalid synchronization frame');
      await this.reserve(bytes.length+this.blockBytes(response.blocks));
      if(bytes.length)held.incoming.push(bytes);
      held.received+=bytes.length;
      held.peerWant=response.want_blocks??[];
      held.offset+=data.length;
      if(complete){held.outgoing=null;held.offset=0;}
      if(response.blocks?.length)await this.locked(record,context=>this.acceptBlocks(context,response.blocks,transfer.want));
      if(response.complete){
        if(held.received)await this.locked(record,async context=>{
          await this.capture(record,context);
          held.state=context.document.receive(held.state,Buffer.concat(held.incoming));
          await this.apply(record,context);
        });
        held.incoming=[];held.received=0;
      }
      if(!held.outgoing&&response.complete){
        let missing;
        await this.locked(record,async context=>{missing=await this.missingBlock(record,context);
          if(response.blocks?.length&&!missing)await this.apply(record,context);
          [held.state,held.outgoing]=context.document.generate(held.state);});
        if(!held.outgoing&&response.idle&&!held.peerWant.length&&!missing){
          const source=record.folder.source;
          const original=source&&['device_id','employee_id','folder_id','identity_fingerprint'].every(key=>source[key]===peer[key]);
          await this.locked(record,async context=>{
            if(context.receipt.peer_sessions?.[sessionKey]===held.sessionId)delete context.receipt.peer_sessions[sessionKey];
            if(original){delete context.receipt.source_unavailable;context.receipt.source_confirmed_at=new Date(this.now()).toISOString();}
            // Only a complete manifest carrying the pinned original member may
            // initialize a replica through another admitted account peer. Two
            // empty newcomers must not certify each other's incomplete snapshot.
            const seeded=source&&context.document.members().some(member=>
              ['device_id','employee_id','folder_id','identity_fingerprint'].every(key=>member[key]===source[key]));
            if(record.folder.account_group_id&&seeded)context.receipt.peer_confirmed_at=new Date(this.now()).toISOString();
            if(context.receipt.initializing&&(original||record.folder.account_group_id&&seeded))await this.apply(record,context,true);
            else await this.persist(context);
          });
          await fs.rm(dir,{recursive:true,force:true});
          this.outbound.delete(binding);return false;
        }
      }
      // The receiver retains its last reply. Until the next request is saved,
      // replaying the already-saved request recovers this acknowledgement.
      if(Number.isSafeInteger(response.frame_index))held.frameIndex=response.frame_index+1;
      delete held.pending;
    }}catch(error){this.outbound.delete(binding);throw error;}
  }
  async run(scope,folderId,authentication,resolvePaths=[]) {
    const key=scope.employeeId+'/'+folderId;if(this.closed)throw Error('Synchronization stopped');
    if(this.updatePauseUntil>this.now())throw Error('Native update draining synchronization; retry later');
    if(this.jobs.has(key)){const active=this.jobs.get(key);return resolvePaths.length?active.then(()=>this.run(scope,folderId,authentication,resolvePaths)):active;}if(this.jobs.size>=2)throw Error('Two folder transfers are already active');
    const job = this.sync(scope,folderId,authentication,resolvePaths).finally(() => {
      this.jobs.delete(key);
      this.onChange?.();
    });
    this.jobs.set(key,job);
    this.onChange?.();
    return job;
  }
  async sync(scope,folderId,authentication,resolvePaths) {
    const record=await this.shared(scope,folderId),location=this.locations(scope.employeeId,folderId);
    try {
      let members,initialRevision,initializing;
      const captureStarted=syncEngineTimingEnabled?performance.now():0;
      try{await this.locked(record,async context=>{
        initialRevision=context.receipt.revision;
        initializing=context.receipt.initializing===true;
        await this.capture(record,context,resolvePaths);
        members=context.document.members();
      });}
      finally{reportSyncEnginePhase('capture',captureStarted);}
      const unique=new Map();if(record.folder.source)unique.set(JSON.stringify(record.folder.source),record.folder.source);
      for(const member of members){if(member.device_id===scope.deviceId&&member.employee_id===scope.employeeId&&member.folder_id===folderId)continue;
        if(Object.hasOwn(member,'workspace_id')||!id(member.employee_id)||!id(member.folder_id)||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(member.device_id||'')||!/^[a-f0-9]{64}$/.test(member.identity_fingerprint||''))throw Error('Invalid synchronized peer');
        unique.set(JSON.stringify(member),member);
      }
      const offered=[...unique.values()];
      const peers=this.selectPeers?await this.selectPeers(record,offered):offered,source=record.folder.source;
      if(!Array.isArray(peers)||peers.length>256||peers.some(peer=>!peer||Object.hasOwn(peer,'workspace_id')||!id(peer.employee_id)||!id(peer.folder_id)||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(peer.device_id||'')||!/^[a-f0-9]{64}$/.test(peer.identity_fingerprint||'')||(!record.folder.account_group_id&&!unique.has(JSON.stringify(peer)))))throw Error('Invalid authorized synchronization peers');
      const primary=source?peers.find(peer=>JSON.stringify(peer)===JSON.stringify(source)):undefined;
      const others=peers.filter(peer=>peer!==primary),peerKey=scope.employeeId+'/'+folderId,cursor=this.peerCursors.get(peerKey)||0;
      // Keep the configured source responsive even when another enrolled peer is
      // offline. Rotate the remaining peers across existing bounded passes.
      const selected=primary?[primary]:[];
      // A fresh replica lets the pinned source make progress before opening other
      // streams. If that source fails, continue this folder's existing alternate
      // before taking another outbound slot.
      const heldAlternate=initializing&&primary&&others.find(peer=>
        this.outbound.get(outboundBinding(record,peer))?.expires>=this.now());
      for(let i=0;i<Math.min(primary?1:2,others.length);i++)selected.push(heldAlternate||others[(cursor+i)%others.length]);
      reportSyncEnginePhase('peer-selection',syncEngineTimingEnabled?performance.now():0,{offered:offered.length,peers:peers.length,selected:selected.length});
      const failures=[];let sourceFailure,connected=0,pending=false,nextCursor=others.length?cursor%others.length:0;
      for(const peer of selected){
        if(peer!==primary)nextCursor=(others.indexOf(peer)+1)%others.length;
        try{
          pending=await this.synchronize(record,peer,authentication)||pending;
          connected++;
          if(initializing&&peer===primary)break;
        }catch(error){failures.push(error);if(peer===primary)sourceFailure=error;}
      }
      this.peerCursors.set(peerKey,nextCursor);
      if((!initializing||!primary||sourceFailure)&&selected.length<peers.length&&nextCursor!==0)pending=true;
      if(sourceFailure){await this.locked(record,async context=>{context.receipt.source_unavailable=true;await this.persist(context);});if(!connected)throw sourceFailure;}
      if(failures.length&&!connected)throw failures[0];
      await this.locked(record,async context=>{await this.apply(record,context);context.receipt.failures=0;context.receipt.retry_at=0;
        if(context.receipt.fetch_head_capture_pending){context.receipt.idle_passes=0;context.receipt.retry_at=this.now()+30000;}
        else if(initialRevision===context.document.heads()&&!pending){context.receipt.idle_passes=Math.min(4,(context.receipt.idle_passes||0)+1);context.receipt.retry_at=this.now()+Math.min(300000,30000*2**context.receipt.idle_passes);}else context.receipt.idle_passes=0;
        if((failures.length||pending)&&context.receipt.status!=='conflict'){context.receipt.status='pending';context.receipt.message=pending?'Transfer resumes automatically on the next pass.':failures.length+' peer connection(s) unavailable; connected peers synchronized.';}
        delete context.receipt.auth_challenge_id;delete context.receipt.console_url;await this.persist(context);});
      if(pending&&this.timer)this.wake();
    } catch(error) {
      const receipt=await json(location.receipt,{}),message=error instanceof Error?error.message:String(error);receipt.status=/budget/i.test(message)?'limited':'blocked';receipt.message=message||'Synchronization failed';receipt.configuration_hash=hash(JSON.stringify(record.folder));
      receipt.failures=Math.min(8,(receipt.failures||0)+1);receipt.retry_at=this.now()+Math.min(300000,30000*2**receipt.failures)+Math.floor(Math.random()*5000);
      if(error?.code==='MODEL_AUTHENTICATION_REQUIRED'){receipt.message='Complete the peer computer’s existing Remote Access verification, then sync again.';if(error.challengeId)receipt.auth_challenge_id=error.challengeId;if(error.consoleUrl)receipt.console_url=error.consoleUrl;}
      await atomic(location.receipt,JSON.stringify(receipt));
      this.onChange?.();
    }
  }
  async refreshWatches(records){
    const active=new Set();
    for(const record of records.filter(item=>item.folder.enabled&&!this.layoutErrors.has(item.employeeId+'/'+item.folder.id))){
      try{await this.authorize(record.scope);}catch{continue;}
      const key=record.employeeId+'/'+record.folder.id,signature=hash(JSON.stringify(record));active.add(key);
      if(this.watches.get(key)?.signature===signature)continue;this.watches.get(key)?.watcher.close();this.watches.delete(key);
      const root=record.folder.path||this.locations(record.employeeId,record.folder.id).source;
      try{
        const stat=await fs.lstat(root);
        const state={signature,root,policy:hash(JSON.stringify(record.folder.excludes??[])),device:stat.dev,inode:stat.ino,generation:0,changedPaths:new Set(),inventoryRequired:true};
        const watcher=require('node:fs').watch(root,{recursive:true,persistent:false},(_event,name)=>{
          if(name){
            const relativeName=String(name).split(path.sep).join('/');
            if(['.aglitignore','.aglit-config'].includes(relativeName))state.inventoryRequired=true;
            else if(ignored(relativeName,(!state.inventoryRequired&&state.scanResult?.excludes)||record.folder.excludes))return;
            else if(state.changedPaths.size<100000)state.changedPaths.add(relativeName);
            else state.inventoryRequired=true;
          }else state.inventoryRequired=true;
          state.generation++;
          this.dirty.add(key);this.wake();
        });
        state.watcher=watcher;
        watcher.on('close',()=>{if(this.watches.get(key)===state)this.watches.delete(key);});
        watcher.on('error',()=>{watcher.close();if(this.watches.get(key)===state)this.watches.delete(key);});
        this.watches.set(key,state);
      }catch{} // An unavailable watch never reuses a filesystem snapshot.
    }
    for(const [key,item]of this.watches)if(!active.has(key)){item.watcher.close();this.watches.delete(key);this.dirty.delete(key);}
  }
  wake(){clearTimeout(this.wakeTimer);this.wakeTimer=setTimeout(()=>{if(this.closed)return;if(this.ticking){this.wake();return;}
    this.ticking=this.tick().catch(()=>{}).finally(()=>{this.ticking=null;});},500);this.wakeTimer.unref();}
  async tick(){
    if(this.updatePauseUntil>this.now()){if(this.timer&&!this.closed)this.armDue(this.updatePauseUntil);return;}
    const records=await this.records();if(this.timer)await this.refreshWatches(records);
    const start=this.tickCursor||0;let nextDue=Infinity;
    for(let offset=0;offset<records.length;offset++){
      if(this.closed)break;
      const index=(start+offset)%records.length,record=records[index];
      if(!record.folder.enabled||this.layoutErrors.has(record.employeeId+'/'+record.folder.id))continue;
      const key=record.employeeId+'/'+record.folder.id,receipt=await json(this.locations(record.employeeId,record.folder.id).receipt,{});
      const retryDue=(receipt.retry_at||0)<=this.now();if(!retryDue)nextDue=Math.min(nextDue,receipt.retry_at);
      // File events should wake healthy folders, but cannot bypass a failure cooldown.
      const dirty=this.dirty.has(key)&&receipt.status!=='limited'&&receipt.status!=='blocked';
      if((retryDue||dirty)&&!this.jobs.has(key)&&this.jobs.size<2){
        this.dirty.delete(key);this.tickCursor=(index+1)%records.length;
        // Preserve the existing two-transfer cap while rotating ready projects.
        // A large or unavailable project cannot hold the scheduler's other slot.
        void this.run(record.scope,record.folder.id).catch(()=>{}).finally(()=>{if(this.timer&&!this.closed)this.wake();});
      }
    }
    // File events wake dirty folders; otherwise sleep until the earliest retry or idle
    // re-pull is due instead of re-reading every receipt on a fixed interval.
    if(this.timer&&!this.closed)this.armDue(nextDue);
  }
  armDue(at){clearTimeout(this.dueTimer);this.dueTimer=null;if(!Number.isFinite(at))return;
    this.dueTimer=setTimeout(()=>{this.dueTimer=null;this.wake();},Math.max(1000,Math.min(at-this.now(),2147483647)));this.dueTimer.unref?.();}
  // A short renewable lease drains existing work without discarding sessions.
  // An abandoned updater automatically releases synchronization.
  pauseForUpdate(){this.updatePauseUntil=this.now()+15000;}
  get activeTransfers(){return this.jobs.size+[...this.sessions.values()].filter(session=>session.busy||session.initializing).length;}
  start(){if(this.timer)return;this.closed=false;this.timer={started:true};this.wake();}
  stop(){this.closed=true;clearTimeout(this.dueTimer);this.dueTimer=null;clearTimeout(this.wakeTimer);this.timer=null;for(const {watcher}of this.watches.values())watcher.close();this.watches.clear();this.sessions.clear();this.outbound.clear();}
}
module.exports={FolderSyncCore,BLOCK,hash,ignored,relative};
