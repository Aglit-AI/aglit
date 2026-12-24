'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {drivePaths} = require('./folder-sync-storage.cjs');
const {promisify} = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const identity = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value) && !['.','..'].includes(value);
const {isPrivateHomePath}=require('./folder-sync-policy.cjs');
function projectFolderName(value) {
  let name = String(value).normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').trim().slice(0,100).replace(/[. ]+$/,'');
  if(!name)name='Project';
  if(name.startsWith('.') || ['folder-sync','provider accounts'].includes(name.toLowerCase()) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))name='_'+name;
  return name.slice(0,100).replace(/[. ]+$/,'');
}
const collisionFolderName=(name,owner,group)=>projectFolderName(name).slice(0,80)+' ('+hash(owner+'\0'+group).slice(0,12)+')';
async function stat(file) { try { return await fs.lstat(file); } catch(e) { if(e.code==='ENOENT')return null; throw e; } }
async function directory(file) {
  await fs.mkdir(file,{recursive:true,mode:0o700});
  const s=await fs.lstat(file);
  if(!s.isDirectory() || s.isSymbolicLink() || await fs.realpath(file)!==path.resolve(file) || process.getuid && s.uid!==process.getuid()) throw Error('Original user-owned drive directory required');
}
async function read(file) {
  if(!await stat(file))return null;
  const s=await fs.lstat(file);
  if(!s.isFile() || s.isSymbolicLink() || process.getuid && s.uid!==process.getuid() || s.size>1024*1024) throw Error('Invalid private drive record');
  return JSON.parse(await fs.readFile(file,'utf8'));
}
async function write(file,value) {
  await directory(path.dirname(file));
  const temporary=file+'.'+crypto.randomUUID()+'.tmp';
  const bytes=JSON.stringify(value);if(JSON.stringify(await read(file))===bytes)return;
  try { await fs.writeFile(temporary,bytes,{flag:'wx',mode:0o600});await fs.rename(temporary,file); }
  finally { await fs.unlink(temporary).catch(e=>{if(e.code!=='ENOENT')throw e;}); }
}
function within(root,file) { const relative=path.relative(root,file);if(!relative || relative==='..' || relative.startsWith('..'+path.sep) || path.isAbsolute(relative))throw Error('Drive migration path leaves its owned directory'); }
async function alias(target,file) {
  const existing=await stat(file);
  if(existing) {
    if(await fs.realpath(file)===await fs.realpath(target))return;
    throw Error('A different folder already exists at '+file);
  }
  await directory(path.dirname(file));
  try {await fs.symlink(target,file,process.platform==='win32'?'junction':'dir');}
  catch(error) {if(error.code!=='EEXIST'||await fs.realpath(file)!==await fs.realpath(target))throw error;}
}
async function hide(file) {
  if(process.platform==='win32')await execFile('attrib',['+H',file,'/L'],{windowsHide:true}).catch(()=>{});
  if(process.platform==='darwin')await execFile('/usr/bin/chflags',['-h','hidden',file]).catch(()=>{});
}
// This conflict belongs to one retained replica, not every project in its profile.
class AglitDriveReplicaSourceConflict extends Error {
  constructor(message='Replica has two different sources; preserve both copies') { super(message); this.name='AglitDriveReplicaSourceConflict'; }
}
class AglitProjectDrive {
  constructor(home=os.homedir()) {
    const layout = drivePaths(home);
    this.root=layout.root;
    this.privateRoot=layout.privateRoot;
    this.otherDriveRoots=['aglit-ai','aglit-ai-dev','aglit-ai-staging'].map(name=>path.join(home,name)).filter(root=>root!==this.root);
    this.stateRoot=path.join(this.privateRoot,'state');
    this.legacyRoot=path.join(this.root,'folder-sync');
    this.pending=new Map();this.queue=Promise.resolve();this.resolved=new Map();
    // A running source checkout must retain its canonical physical path. Native
    // profile/history custody and the development watcher are pinned to it.
    this.pinnedSources=new Set();
    this.protectedPaths=[process.cwd(),__dirname,process.env.AGLIT_DEV_SOURCE_ROOT].filter(value=>typeof value==='string'&&path.isAbsolute(value)).map(value=>path.resolve(value));
  }
  async initialize(profile) {
    if(this.pending.has(profile))return this.pending.get(profile);
    const opening=(async()=>{
      await directory(this.stateRoot);await directory(this.root);
      const indexFile=path.join(this.legacyRoot,'.profiles',profile+'.json');
      const index=await read(indexFile);
      if(!index)return;
      if(!Array.isArray(index)||index.length>256)throw Error('Invalid legacy drive index');
      for(const key of index) {
        if(!identity(key.employeeId)||!identity(key.folderId))throw Error('Invalid legacy drive identity');
        const old=path.join(this.legacyRoot,key.employeeId,key.folderId), target=path.join(this.stateRoot,key.employeeId,key.folderId);
        within(this.legacyRoot,old);within(this.stateRoot,target);
        const s=await stat(old);if(!s)continue;
        if(s.isSymbolicLink()) { if(await fs.realpath(old)!==target)throw Error('Legacy drive alias changed');continue; }
        const source=path.join(old,'source'),receiptFile=path.join(target,'legacy-layout.json');
        const receipt=await read(receiptFile);
        const resumed=receipt?.profile===profile&&receipt.employeeId===key.employeeId&&receipt.folderId===key.folderId&&receipt.legacy===old&&receipt.source===source;
        const record=await read(path.join(old,'state','config.json'))||(resumed?await read(path.join(target,'state','config.json')):null);
        if(record?.profile!==profile || record.employeeId!==key.employeeId || record.folder?.id!==key.folderId)throw Error('Legacy drive record belongs to another profile');
        const comparison=value=>process.platform==='win32'?value.toLowerCase():value;
        // Reserved sources also retain their canonical path when Dev is stopped.
        const protectedSource=resumed||Boolean(await stat(source))||this.protectedPaths.some(value=>comparison(value)===comparison(source)||comparison(value).startsWith(comparison(source)+path.sep));
        if(protectedSource) {
          if(await stat(target)&&!resumed)throw Error('Drive migration has an unbound state directory; preserve both copies');
          if(await fs.realpath(source)!==source || !(await fs.lstat(source)).isDirectory())throw Error('Original running source checkout required');
          await directory(target);
          // Write the bound receipt before moving any metadata, so an interrupted
          // metadata migration resumes without moving or replacing the checkout.
          await write(receiptFile,{profile,employeeId:key.employeeId,folderId:key.folderId,legacy:old,source});
          for(const name of ['state','recovery','blocks','logs']) {
            const from=path.join(old,name),to=path.join(target,name),entry=await stat(from);
            within(old,from);within(target,to);
            if(entry?.isSymbolicLink()) {if(await fs.realpath(from)!==to)throw Error('Legacy metadata alias changed');continue;}
            if(entry) {
              if(await stat(to))throw Error('Drive migration has two metadata directories; preserve both copies');
              await fs.rename(from,to);
            } else await directory(to);
            await alias(to,from);
          }
          await alias(source,path.join(target,'source'));
          this.pinnedSources.add(source);
        } else {
          if(await stat(target))throw Error('Drive migration has two state directories; preserve both copies');
          await directory(path.dirname(target));await fs.rename(old,target);await alias(target,old);
        }
      }
      const profiles=path.join(this.stateRoot,'.profiles');await directory(profiles);
      const from=path.join(this.legacyRoot,'.profiles',profile+'.json'),to=path.join(profiles,profile+'.json');
      if(await stat(from) && !await stat(to))await fs.copyFile(from,to,require('node:fs').constants.COPYFILE_EXCL);
      await hide(this.legacyRoot);
    })();
    this.pending.set(profile,opening);opening.catch(()=>this.pending.delete(profile));return opening;
  }
  isProjectPath(source,name) {return path.dirname(source)===this.root && path.basename(source)===projectFolderName(name);}
  isReplicaPath(source,employeeId,folderId) {
    return identity(employeeId)&&identity(folderId)&&source===path.join(this.legacyRoot,employeeId,folderId,'source');
  }
  async ensureReplicaSource(record,locations) {
    if(record.folder.role!=='follow')return;
    const legacy=path.join(this.legacyRoot,record.employeeId,record.folder.id,'source');
    if(record.folder.account_group_id) {
      const saved=await read(this.groupFile(record.scope.ownerId,record.folder.account_group_id));
      if(saved&&(saved.owner!==record.scope.ownerId||saved.group!==record.folder.account_group_id))throw Error('Drive project binding changed');
      if(saved?.source&&await stat(saved.source)) {
        const current=await stat(locations.source);
        const currentTarget=current?await fs.realpath(locations.source).catch(error=>{if(error.code==='ENOENT')return null;throw error;}):null;
        const originalTarget=await fs.realpath(saved.source);
        if(current&&currentTarget!==originalTarget) {
          const boundFile=path.join(locations.state,'config.json'),bound=await read(boundFile);
          const boundIdentity=bound?.profile===record.profile&&bound.employeeId===record.employeeId&&bound.folder?.id===record.folder.id&&
            bound.folder.account_group_id===record.folder.account_group_id&&bound.scope?.ownerId===record.scope.ownerId&&bound.scope.deviceId===record.scope.deviceId;
          const occurrence=await fs.lstat(locations.source,{bigint:true}),sourceInfo=await fs.stat(saved.source,{bigint:true});
          const samePath=(a,b)=>process.platform==='win32'?path.toNamespacedPath(path.resolve(a)).toLowerCase()===path.toNamespacedPath(path.resolve(b)).toLowerCase():path.resolve(a)===path.resolve(b);
          let renamedAlias=false;
          if(current.isSymbolicLink()&&boundIdentity&&(!bound.folder.path||bound.folder.path===saved.source)&&saved.inode===String(sourceInfo.dev)+':'+String(sourceInfo.ino)) {
            if(currentTarget) {
              const other=await this.groupAt(record.scope.ownerId,currentTarget);
              renamedAlias=Boolean(other&&other!==record.folder.account_group_id);
            } else {
              const oldTarget=path.resolve(path.dirname(locations.source),await fs.readlink(locations.source));
              renamedAlias=samePath(path.dirname(oldTarget),this.root)&&!await stat(oldTarget);
            }
          }
          const interruptedAlias=currentTarget===legacy&&(await fs.readdir(legacy)).length===0;
          if(!current.isSymbolicLink()||!boundIdentity||!renamedAlias&&!interruptedAlias)throw new AglitDriveReplicaSourceConflict();
          // Repair only this bound private symlink. Every old target directory
          // remains intact, including a separately registered replacement A.
          within(this.stateRoot,locations.source);
          const fresh=await fs.lstat(locations.source,{bigint:true}),freshTarget=await fs.realpath(locations.source).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
          const freshSource=await fs.stat(saved.source,{bigint:true});
          if(!fresh.isSymbolicLink()||fresh.dev!==occurrence.dev||fresh.ino!==occurrence.ino||fresh.ctimeNs!==occurrence.ctimeNs||freshTarget!==currentTarget||
            String(freshSource.dev)+':'+String(freshSource.ino)!==String(sourceInfo.dev)+':'+String(sourceInfo.ino)||
            JSON.stringify(await read(boundFile))!==JSON.stringify(bound)||JSON.stringify(await read(this.groupFile(record.scope.ownerId,record.folder.account_group_id)))!==JSON.stringify(saved))
            throw new AglitDriveReplicaSourceConflict();
          await fs.unlink(locations.source);if(interruptedAlias)await hide(this.legacyRoot);
        }
        await alias(saved.source,locations.source);if(this.isReplicaPath(saved.source,record.employeeId,record.folder.id))await hide(this.legacyRoot);return;
      }
      // Fresh account replicas are real folders directly in the drive. Existing
      // legacy checkout paths remain canonical for their original receipts.
      if(!await stat(legacy))return;
    }
    if(record.folder.path&&!this.isReplicaPath(record.folder.path,record.employeeId,record.folder.id)||await stat(locations.source))return;
    if(!identity(record.employeeId)||!identity(record.folder.id))throw Error('Invalid managed replica identity');
    const employee=path.join(this.legacyRoot,record.employeeId),base=path.join(employee,record.folder.id);
    if(await stat(base)) {
      const saved=await read(path.join(locations.state,'config.json'))||await read(path.join(base,'state','config.json'));
      if(saved?.profile!==record.profile||saved.employeeId!==record.employeeId||saved.folder?.id!==record.folder.id||saved.scope?.ownerId!==record.scope.ownerId||saved.scope?.deviceId!==record.scope.deviceId)throw Error('Existing replica has no bound original configuration; preserve its source');
    }
    // Existing legacy projections retain the source directory in their receipts.
    // Fresh account replicas returned above and use real flat drive folders.
    for(const directoryPath of [this.legacyRoot,employee,base,path.join(base,'source')])await directory(directoryPath);
    await alias(path.join(base,'source'),locations.source);
  }
  groupFile(owner,group) { return path.join(this.privateRoot,'projects',hash(owner+'\0'+group)+'.json'); }
  async ownershipBindings() {
    const directory=path.join(this.privateRoot,'projects'),bindings=[];
    if(!await stat(directory))return bindings;
    for(const name of await fs.readdir(directory)) {
      if(!/^[a-f0-9]{64}\.json$/.test(name))continue;
      const saved=await read(path.join(directory,name));
      if(!saved||typeof saved.owner!=='string'||!saved.owner||typeof saved.source!=='string'||!path.isAbsolute(saved.source)||saved.inode!=null&&!/^\d+:\d+$/.test(saved.inode))throw Error('Invalid drive source ownership');
      let inode=saved.inode;
      if(inode==null) {
        const current=await fs.stat(saved.source,{bigint:true}).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
        inode=current?String(current.dev)+':'+String(current.ino):null;
      }
      bindings.push({...saved,inode});
    }
    return bindings;
  }
  async sourceOwnership(owner,source,bindings) {
    const nested=(parent,child)=>{const relative=path.relative(parent,child);return !relative||relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative);};
    let own=bindings.some(value=>value.owner===owner&&nested(value.source,source));
    if(bindings.some(value=>value.owner!==owner&&(nested(value.source,source)||nested(source,value.source))))return {own,foreign:true};
    const byInode=new Map(bindings.map(value=>[value.inode,value.owner]));
    for(let current=source,depth=0;;depth++) {
      if(depth>128)throw Error('Drive source ownership depth exceeds its bound');
      const info=await fs.stat(current,{bigint:true}),inode=String(info.dev)+':'+String(info.ino);
      const matches=bindings.filter(value=>value.inode===inode);
      if(matches.some(value=>value.owner!==owner))return {own,foreign:true};
      if(byInode.get(inode)===owner)own=true;
      const claim=await read(path.join(this.privateRoot,'sources',hash(inode)+'.json'));
      if(claim) {
        if(typeof claim.owner!=='string'||!claim.owner||claim.inode!==inode)throw Error('Invalid drive source ownership claim');
        if(claim.owner!==owner)return {own,foreign:true};
        own=true;
      }
      const parent=path.dirname(current);if(parent===current)break;current=parent;
    }
    return {own,foreign:false};
  }
  isOtherDrive(source) {
    return this.otherDriveRoots.some(root => {
      const relative = path.relative(root, source);
      return !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
    });
  }
  async claimSource(owner,source) {
    if(!await stat(source))return;
    source=await fs.realpath(source);
    if (this.isOtherDrive(source)) throw Error('Project belongs to another Aglit Drive environment');
    // Explicit project selection may reuse a local source across accounts/profiles.
    // Keep the first claim for conservative automatic discovery; never transfer it.
    const info=await fs.stat(source,{bigint:true}),inode=String(info.dev)+':'+String(info.ino);
    const file=path.join(this.privateRoot,'sources',hash(inode)+'.json');await directory(path.dirname(file));
    try {await fs.writeFile(file,JSON.stringify({owner,inode}),{flag:'wx',mode:0o600});}
    catch(error) {
      if(error.code!=='EEXIST')throw error;
      const saved=await read(file);if(typeof saved?.owner!=='string'||!saved.owner||saved.inode!==inode)throw Error('Invalid drive source ownership claim');
    }
  }
  async groupAt(owner,source) {
    const dir=path.join(this.privateRoot,'projects');if(!await stat(dir))return null;
    const real=await fs.realpath(source),s=await fs.stat(real,{bigint:true});
    for(const name of await fs.readdir(dir)) {
      if(!/^[a-f0-9]{64}\.json$/.test(name))continue;
      const record=await read(path.join(dir,name));
      if(record?.owner!==owner)continue;
      if(record.inode!=null?record.inode===String(s.dev)+':'+String(s.ino):record.source===real)return record.group;
    }
    return null;
  }
  async discoveredName(owner,group,entry) {
    if(!group)return entry.name;
    const saved=await read(this.groupFile(owner,group));
    // Disambiguating a local folder must not rename the shared project.
    return saved?.owner===owner&&saved.group===group&&saved.projectName&&saved.source===entry.path&&
      path.basename(saved.visible)===entry.name?saved.projectName:entry.name;
  }
  async releaseVisibleCompatibility(record,previous,source,visible,aliases,inode) {
    const owner=record.scope.ownerId,group=record.folder.account_group_id;
    const samePath=(a,b)=>process.platform==='win32'?path.toNamespacedPath(path.resolve(a)).toLowerCase()===path.toNamespacedPath(path.resolve(b)).toLowerCase():path.resolve(a)===path.resolve(b);
    const occurrence=(a,b)=>a&&b&&a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
    const checked=async file=>fs.lstat(file,{bigint:true}).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
    const bound=async()=>{
      const saved=await read(this.groupFile(owner,group)),current=await fs.stat(source,{bigint:true});
      if(saved?.owner!==owner||saved.group!==group||!samePath(saved.source,source)||saved.inode!==inode||String(current.dev)+':'+String(current.ino)!==inode)
        throw Error('Drive project binding changed during rename');
    };
    for(const old of new Set(aliases)) {
      within(this.root,old);
      if(path.dirname(old)!==this.root)throw Error('Compatibility path is outside the visible drive');
      if(samePath(old,visible)||samePath(old,source)||projectFolderName(path.basename(old)).toLowerCase()===projectFolderName(path.basename(visible)).toLowerCase())continue;
      const slot=path.join(this.privateRoot,'names',hash(projectFolderName(path.basename(old)).toLowerCase())+'.json');
      const ownSlot=async()=>{
        const saved=await read(slot);
        return saved==null||saved.owner===owner&&saved.group===group&&Object.keys(saved).every(key=>['owner','group'].includes(key));
      };
      if(!await ownSlot())continue;
      await bound();
      const link=await checked(old);
      if(link?.isSymbolicLink()) {
        const targetMatches=async()=>{
          const target=await fs.realpath(old).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
          if(target)return samePath(target,source);
          const targetPath=path.resolve(path.dirname(old),await fs.readlink(old));
          return previous?.owner===owner&&previous.group===group&&previous.inode===inode&&samePath(targetPath,previous.source);
        };
        if(await targetMatches()&&occurrence(link,await checked(old))&&await ownSlot()) {
          await bound();
          if(await targetMatches()&&occurrence(link,await checked(old)))await fs.unlink(old);
        }
      }
      // Release only this renamed project's exact old name reservation. Real
      // directories and unknown replacement links retain every byte and target.
      const before=await checked(slot);
      if(!before)continue;
      if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.size>16384n||process.getuid&&before.uid!==BigInt(process.getuid()))
        throw Error('Drive name binding changed');
      if(await ownSlot()&&occurrence(before,await checked(slot))) {
        await bound();
        if(await ownSlot()&&occurrence(before,await checked(slot)))await fs.unlink(slot);
      }
    }
  }
  async entries(owner) {
    await directory(this.root);const entries=[],compatibility=new Set();
    const bindings=await this.ownershipBindings();let unresolvedForeign=false;
    for(const saved of bindings) {
      if(saved.owner===owner)for(const alias of saved.aliases||[])compatibility.add(alias);
      else {
        const current=await fs.stat(saved.source,{bigint:true}).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
        if(!current||String(current.dev)+':'+String(current.ino)!==saved.inode)unresolvedForeign=true;
      }
    }
    for(const entry of await fs.readdir(this.root,{withFileTypes:true})) {
      if(entry.name.startsWith('.') || ['folder-sync','provider accounts'].includes(entry.name.toLowerCase()) || !entry.isDirectory()&&!entry.isSymbolicLink())continue;
      const visible=path.join(this.root,entry.name);
      // Never follow an SMB projection during source discovery, even if a
      // user moved it into the watched folder or the tunnel has gone away.
      if(process.platform==='win32' && entry.isSymbolicLink()) {
        const target=await fs.readlink(visible).catch(()=>null);
        if(!target || target.startsWith('\\\\'))continue;
      }
      if(compatibility.has(visible)&&entry.isSymbolicLink()) {
        const target=await fs.realpath(visible).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
        if(bindings.some(saved=>saved.owner===owner&&(saved.aliases||[]).includes(visible)&&saved.source===target))continue;
      }
      try {projectFolderName(entry.name);}catch {continue;}
      let source,s;
      try {source=await fs.realpath(visible);s=await fs.stat(source);}catch(error){if(['ENOENT','ELOOP'].includes(error.code))continue;throw error;}
      if(!s.isDirectory() || process.getuid && s.uid!==process.getuid())continue;
      if(this.isOtherDrive(source) || source===path.parse(source).root || source===path.dirname(this.root) || source===this.root || source.startsWith(this.privateRoot+path.sep) || isPrivateHomePath(path,path.dirname(this.root),source))continue;
      const ownership=await this.sourceOwnership(owner,source,bindings);
      // A missing foreign source may have been renamed, including with its
      // parent. Unknown folders are not implicit consent to share its bytes.
      if(ownership.foreign||unresolvedForeign&&!ownership.own)continue;
      entries.push({name:entry.name,path:source});
    }
    return entries;
  }
  prepare(record,locations,busy,ignored) {
    const next=this.queue.catch(()=>{}).then(()=>this.prepareNow(record,locations,busy,ignored));this.queue=next;return next;
  }
  rebind(record,locations,target,authorize) {
    if(typeof authorize!=='function')throw Error('Current project owner authorization required');
    const next=this.queue.catch(()=>{}).then(()=>this.rebindNow(record,locations,target,authorize));this.queue=next;return next;
  }
  // Owner-selected local source adoption. Account/group membership and the
  // original peer identity stay unchanged; no remote registration is created.
  async rebindNow(record,locations,target,authorize) {
    await authorize();
    const owner=record.scope.ownerId,group=record.folder.account_group_id;
    if(!group||!record.folder.enabled)throw Error('Choose an enabled registered project');
    if(typeof target!=='string'||!path.isAbsolute(target)||await fs.realpath(target)!==path.resolve(target))throw Error('Choose an existing canonical project directory');
    const info=await fs.lstat(target,{bigint:true});
    if(!info.isDirectory()||info.isSymbolicLink()||process.getuid&&info.uid!==BigInt(process.getuid()))throw Error('Original user-owned project directory required');
    const home=path.dirname(this.root),nested=(parent,child)=>{const r=path.relative(parent,child);return !r||r!=='..'&&!r.startsWith('..'+path.sep)&&!path.isAbsolute(r);};
    if(this.isOtherDrive(target) || [path.parse(target).root,home,this.root].includes(target)||isPrivateHomePath(path,home,target))throw Error('Private application and credential directories cannot be shared');
    const file=this.groupFile(owner,group),before=await read(file);
    if(before?.owner!==owner||before.group!==group||!before.inode)throw Error('Original registered project binding required');
    if(before.source===target)return {source:target,recovery:before.rebindRecovery};
    if(nested(before.source,target)||nested(target,before.source))throw Error('Project sources must not contain each other');
    const old=await fs.stat(before.source,{bigint:true});
    if(String(old.dev)+':'+String(old.ino)!==before.inode)throw Error('Original project directory changed');
    const bindings=await this.ownershipBindings();
    if((await this.sourceOwnership(owner,target,bindings)).foreign||bindings.some(b=>b.owner===owner&&b.group!==group&&(nested(b.source,target)||nested(target,b.source))))throw Error('Target belongs to another registered project');
    const visible=before.visible;
    const originalVisible=path.join(this.root,projectFolderName(record.folder.name));
    const collisionVisible=path.join(this.root,collisionFolderName(record.folder.name,owner,group));
    if((visible!==originalVisible&&!(before.projectName===record.folder.name&&visible===collisionVisible))||await fs.realpath(visible)!==before.source)throw Error('Original visible project changed');
    const journal=path.join(locations.state,'local-source-rebind.json');
    if(await stat(journal))throw Error('A previous source adoption needs recovery; preserve both directories');
    const visibleInfo=await fs.lstat(visible,{bigint:true});
    if(before.source!==visible&&!visibleInfo.isSymbolicLink())throw Error('Original project alias required');
    for(const link of before.sourceAliases||[]) {
      within(this.stateRoot,link);
      const entry=await stat(link);
      if(!entry?.isSymbolicLink()||await fs.realpath(link)!==before.source)throw Error('Original project source alias changed');
    }
    const recovery=before.source===visible?path.join(locations.recovery,'source-before-rebind'):before.source;
    if(before.source===visible&&await stat(recovery))throw Error('A retained source already exists; preserve both directories');
    const targetInode=String(info.dev)+':'+String(info.ino);
    // Persist recovery intent before moving any original bytes. Never copy over
    // target files, check out Git, or touch either repository's index/refs.
    await directory(locations.recovery);
    await authorize();
    await write(journal,{owner,group,from:before.source,to:target,recovery,before,targetInode,status:'prepared'});
    await this.claimSource(owner,target);
    const fresh=await fs.lstat(visible,{bigint:true}),freshTarget=await fs.stat(target,{bigint:true});
    if(fresh.dev!==visibleInfo.dev||fresh.ino!==visibleInfo.ino||fresh.ctimeNs!==visibleInfo.ctimeNs||String(freshTarget.dev)+':'+String(freshTarget.ino)!==targetInode||JSON.stringify(await read(file))!==JSON.stringify(before))throw Error('Project source changed during adoption; preserve the recovery intent');
    await authorize();
    if(before.source===visible)await fs.rename(visible,recovery);
    else {if(!visibleInfo.isSymbolicLink())throw Error('Original project alias required');await fs.unlink(visible);}
    await alias(target,visible);
    for(const link of before.sourceAliases||[]) {
      within(this.stateRoot,link);
      const entry=await stat(link);
      if(entry?.isSymbolicLink()) {
        const destination=await fs.realpath(link).catch(()=>null);
        if(destination===target)continue;
        if(destination!==before.source&&destination!==recovery)throw Error('A project source alias changed; preserve both directories');
        await fs.unlink(link);await alias(target,link);
      } else if(entry)throw Error('A project source alias is a real directory; preserve it');
    }
    await authorize();
    await write(file,{...before,source:target,inode:targetInode,rebindRecovery:recovery});
    this.resolved.delete(owner+'\0'+record.employeeId+'\0'+record.folder.id);
    await write(journal,{owner,group,from:before.source,to:target,recovery,targetInode,status:'completed'});
    return {source:target,recovery};
  }
  async prepareNow(record,locations,busy,ignored) {
    const cacheKey=record.scope.ownerId+'\0'+record.employeeId+'\0'+record.folder.id;
    const signature=JSON.stringify(record.folder),cached=this.resolved.get(cacheKey);
    if(cached?.signature===signature){await this.claimSource(record.scope.ownerId,cached.source);return cached.source;}
    if(record.folder.path)await this.claimSource(record.scope.ownerId,record.folder.path);
    const folder=record.folder,group=folder.account_group_id;
    await this.ensureReplicaSource(record,locations);
    const pinned=await fs.realpath(locations.source).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
    const retainedSource=(this.pinnedSources.has(pinned)||this.isReplicaPath(pinned,record.employeeId,folder.id))?pinned:null;
    if(!group)return retainedSource||folder.path||locations.source;
    const file=this.groupFile(record.scope.ownerId,group),previous=await read(file);
    if(previous?.source)await this.claimSource(record.scope.ownerId,previous.source);
    if(!folder.enabled&&!previous)return retainedSource||folder.path||locations.source;
    if(busy&&previous&&await stat(previous.source))return previous.source;
    let name=projectFolderName(folder.name),visible=path.join(this.root,name);
    const aliases=[...(previous?.aliases||[])],sourceAliases=[...(previous?.sourceAliases||[])];
    within(this.root,visible);
    if(previous?.inode&&aliases.length) {
      const original=await fs.stat(previous.source,{bigint:true}).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
      if(original&&String(original.dev)+':'+String(original.ino)===previous.inode) {
        await this.releaseVisibleCompatibility(record,previous,previous.source,previous.visible,aliases,previous.inode);
        aliases.length=0;
      }
    }
    const slot=path.join(this.privateRoot,'names',hash(name.toLowerCase())+'.json');
    await directory(path.dirname(slot));
    const claim={owner:record.scope.ownerId,group};
    try {await fs.writeFile(slot,JSON.stringify(claim),{flag:'wx',mode:0o600});}
    catch(e) {
      if(e.code!=='EEXIST')throw e;
      const saved=await read(slot);
      if(saved?.owner!==claim.owner||saved.group!==group) {
        const selected=folder.path&&await fs.realpath(folder.path);
        const existing=await fs.realpath(visible).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
        if(!selected||selected!==existing) {
          if(folder.role!=='follow')throw new AglitDriveReplicaSourceConflict('Another project already uses the drive folder '+name);
          // Preserve the other profile/account's source and give this incoming
          // replica a stable local path without changing its shared name.
          name=collisionFolderName(folder.name,record.scope.ownerId,group);visible=path.join(this.root,name);
          const alternate=path.join(this.privateRoot,'names',hash(name.toLowerCase())+'.json');
          try {await fs.writeFile(alternate,JSON.stringify(claim),{flag:'wx',mode:0o600});}
          catch(error) {
            if(error.code!=='EEXIST')throw error;
            const reserved=await read(alternate);
            if(reserved?.owner!==claim.owner||reserved.group!==group)throw new AglitDriveReplicaSourceConflict('Another project already uses the drive folder '+name);
          }
          if(await stat(visible)&&previous?.visible!==visible)throw new AglitDriveReplicaSourceConflict('A different folder already uses the drive folder '+name);
        }
      }
    }

    let source=folder.path||previous?.source||visible;
    if(folder.role==='share') {
      source=await fs.realpath(folder.path);
      if(path.dirname(source)!==this.root)await alias(source,visible);
      else if(source!==visible) {
        if(await stat(visible) && await fs.realpath(visible)!==source)throw Error('A different folder already uses the renamed project path');
        await fs.rename(source,visible);source=visible;
      }
    } else if(retainedSource) {
      source=retainedSource;await alias(source,visible);
      if(!sourceAliases.includes(locations.source))sourceAliases.push(locations.source);
    } else if(previous && previous.visible!==visible) {
      source=previous.source;
      const renamed=await stat(visible);
      if(renamed && previous.inode===await fs.stat(visible,{bigint:true}).then(s=>String(s.dev)+':'+String(s.ino))) {
        if(previous.source===previous.visible && previous.visible.toLowerCase()===visible.toLowerCase())await fs.rename(previous.visible,visible);
        source=visible;
      }
      if(source===previous.visible) {
        if(await stat(visible))throw Error('A different folder already uses the renamed project path');
        within(this.root,source);await fs.rename(source,visible);source=visible;
      } else if(source!==visible)await alias(source,visible);
    } else {
      source=previous?.source||visible;
      const legacy=locations.source;
      if(legacy!==source && await stat(legacy) && !(await fs.lstat(legacy)).isSymbolicLink()) {
        if(!await stat(source)) {await directory(path.dirname(source));within(this.stateRoot,legacy);await fs.rename(legacy,source);}
        else {
          await this.copyMissing(legacy,source,folder.excludes,ignored);
          const recovery=path.join(locations.recovery,'before-flat-'+crypto.randomUUID());
          within(this.stateRoot,legacy);within(this.stateRoot,recovery);await directory(path.dirname(recovery));await fs.rename(legacy,recovery);
          await write(path.join(locations.state,'flat-migration.json'),{source,recovery});
        }
        await alias(source,legacy);if(!sourceAliases.includes(legacy))sourceAliases.push(legacy);
      }
      await directory(source);
    }
    if(folder.role==='follow'&&locations.source!==source&&!sourceAliases.includes(locations.source))sourceAliases.push(locations.source);
    const retiredAliases=[...aliases,...(previous&&previous.visible!==visible?[previous.visible]:[])];
    for(const old of sourceAliases) {
      within(this.stateRoot,old);
      const link=await stat(old);
      if(link?.isSymbolicLink() && await fs.realpath(old).catch(()=>null)!==source)await fs.unlink(old);
      await alias(source,old);
    }
    await this.claimSource(record.scope.ownerId,source);
    const s=await fs.stat(source,{bigint:true});
    const inode=String(s.dev)+':'+String(s.ino);
    await write(file,{...claim,name,projectName:folder.name,visible,source,sourceAliases,aliases:[],inode});
    await this.releaseVisibleCompatibility(record,previous,source,visible,retiredAliases,inode);
    this.resolved.set(cacheKey,{signature,source});return source;
  }
  async copyMissing(from,to,excludes,ignored,prefix='') {
    await directory(to);
    for(const entry of await fs.readdir(from,{withFileTypes:true})) {
      const relative=prefix?prefix+'/'+entry.name:entry.name;
      if(ignored(relative,excludes)||entry.isSymbolicLink())continue;
      const target=path.join(to,entry.name),original=path.join(from,entry.name);
      if(entry.isDirectory()) {if(!await stat(target)||(await fs.lstat(target)).isDirectory())await this.copyMissing(original,target,excludes,ignored,relative);}
      else if(entry.isFile())try {await fs.copyFile(original,target,require('node:fs').constants.COPYFILE_EXCL);}catch(e){if(e.code!=='EEXIST')throw e;}
    }
  }
}
module.exports={readPrivateDriveRecord:read,writePrivateDriveRecord:write,AglitProjectDrive,AglitDriveReplicaSourceConflict,projectFolderName};
