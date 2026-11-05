'use strict';

// Device-local follower engine. The caller supplies an authenticated Aglit
// transport; this module cannot open a network connection or choose a peer.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const BLOCK = 64 * 1024;
const MAX_FILE = 16 * 1024 * 1024;
const MAX_FILES = 50000;
const DAILY_BYTES = 512 * 1024 * 1024;
const PASS_BYTES = 16 * 1024 * 1024;
const RECOVERY_BYTES = 256 * 1024 * 1024;
const MAX_MESSAGE = 128 * 1024 * 1024;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const id = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value) && value !== '.' && value !== '..';
const excludedNames = new Set(['.git','.agents','.aglit-ai','.ssh','.gnupg','.aws','.azure','.kube','.codex','.claude','.npmrc','.pypirc','.DS_Store','secrets','certs','id_rsa','id_ed25519','python-standalone','node_modules','.pnpm-store','Pods','DerivedData','.build','.cache','.next','.nx','.wrangler','dist','dist-electron','dist-dev-electron','coverage','artifacts','credentials.json','oauth-tokens.json']);
function relative(value) {
  if (typeof value !== 'string' || value.length > 1024 || value.includes('\\') || value.includes('\0') ||
      value.split('/').some(part => !part || part === '.' || part === '..' || /[:\x00-\x1f<>"|?*]/.test(part) || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw Error('Unsafe synchronized path');
  return value;
}
function ignored(value, excludes = []) {
  const parts = value.split('/');
  if (parts.some(part => excludedNames.has(part) || /^\.sync-[a-f0-9-]+$/i.test(part) || /^\.env(?:\.|$)/i.test(part) || /\.(?:pem|key|p12|p8|keystore|jks|mobileprovision|sqlite(?:-.*)?|log|tsbuildinfo|tvm)$/i.test(part))) return true;
  return excludes.some(pattern => {
    const expression = pattern.split('**').map(piece => piece.split('*').map(s => s.replace(/[|\\{}()[\]^$+?.]/g,'\\$&')).join('[^/]*')).join('.*');
    return new RegExp('^(?:'+expression+')(?:/.*)?$').test(value) || (!pattern.includes('/') && parts.some(part => new RegExp('^'+expression+'$').test(part)));
  });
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
    if (!before.isFile() || before.size > MAX_FILE) throw Error('File exceeds synchronization limits');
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
async function json(file, fallback) {
  try { const {bytes} = await readRegular(file); return JSON.parse(bytes.toString('utf8')); }
  catch (error) { if(error.code === 'ENOENT') return fallback; throw error; }
}
async function atomic(file, bytes) {
  await directory(path.dirname(file));
  const temporary = path.join(path.dirname(file),'.sync-'+crypto.randomUUID());
  await fs.writeFile(temporary,bytes,{mode:0o600,flag:'wx'});
  try { await fs.rename(temporary,file); } finally { await fs.unlink(temporary).catch(error => { if(error.code !== 'ENOENT') throw error; }); }
}
class FolderSyncCore {
  constructor({profile, root = path.join(os.homedir(),'.aglit-ai','folder-sync'), authorize, request, connection, now = Date.now}) {
    this.root=path.resolve(root); this.profile=hash(profile); this.authorize=authorize; this.request=request; this.now=now;
    this.index=path.join(this.root,'.profiles',this.profile+'.json'); this.jobs=new Map();  this.cache=new Map(); this.closed=false;
    this.queue=Promise.resolve(); this.budgetQueue=Promise.resolve(); this.connection=connection; this.documents=new Map(); this.locks=new Map(); this.sessions=new Map(); this.outbound=new Map(); this.watches=new Map(); this.dirty=new Set();
  }
  locations(employeeId,folderId) {
    if (!id(employeeId) || !id(folderId)) throw Error('Invalid employee or folder identity');
    const base=path.join(this.root,employeeId,folderId);
    return {base,source:path.join(base,'source'),state:path.join(base,'state'),recovery:path.join(base,'recovery'),logs:path.join(base,'logs'),config:path.join(base,'state','config.json'),receipt:path.join(base,'state','receipt.json')};
  }
  async records() {
    const index=await json(this.index,[]);
    if (!Array.isArray(index) || index.length > 256) throw Error('Invalid sync index');
    const records=[];
    for(const key of index) {
      const location=this.locations(key.employeeId,key.folderId);
      const record=await json(location.config,null);
      if (!record || record.profile !== this.profile || record.employeeId !== key.employeeId || record.folder.id !== key.folderId) throw Error('Sync configuration binding changed');
      records.push(record);
    }
    return records;
  }
  async configure(scope, folders) {
    const operation=this.queue.catch(()=>{}).then(async()=>{
      await this.authorize(scope);
      if(!Array.isArray(folders) || folders.length>16 || new Set(folders.map(f=>f.id)).size!==folders.length) throw Error('At most 16 uniquely identified folders are supported');
      for(const folder of folders) {
        if(!id(folder.id) || typeof folder.name!=='string' || !folder.name.trim() || folder.name.length>100 || typeof folder.enabled!=='boolean' || !['share','follow'].includes(folder.role) || !Array.isArray(folder.excludes) || folder.excludes.length>64 || folder.excludes.some(v=>typeof v!=='string'||!v||v.length>200||v.includes('\\')||v.split('/').includes('..'))) throw Error('Invalid folder configuration');
        if(folder.role==='share') {
          if(typeof folder.path!=='string'||!path.isAbsolute(folder.path)||path.resolve(folder.path)===path.parse(folder.path).root || await fs.realpath(folder.path)!==path.resolve(folder.path) || !(await fs.lstat(folder.path)).isDirectory()) throw Error('Choose an existing canonical source directory');
          if(path.resolve(folder.path)===os.homedir() || path.resolve(folder.path).startsWith(this.root+path.sep)) throw Error('Choose a project folder outside the sync data directory');
          for(const privateName of ['.aglit-ai','.ssh','.gnupg','.aws','.azure','.kube','.codex','.claude','.config','Library','AppData']) {
            const privateRoot=path.join(os.homedir(),privateName);
            if(path.resolve(folder.path)===privateRoot||path.resolve(folder.path).startsWith(privateRoot+path.sep))throw Error('Private application and credential directories cannot be shared');
          }
        } else if(!folder.source || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(folder.source.device_id||'') || !id(folder.source.agent_id) || !id(folder.source.folder_id) || !/^[a-f0-9]{64}$/.test(folder.source.identity_fingerprint||'')) throw Error('Valid source connection details are required');
      }
      const records=await this.records();
      const others=records.filter(r=>r.employeeId!==scope.employeeId||r.scope.ownerId!==scope.ownerId||r.scope.agentId!==scope.agentId);
      if(others.length+folders.length>256)throw Error('This runtime has reached its synchronized-folder limit');
      for(const folder of folders) {
        const location=this.locations(scope.employeeId,folder.id);
        const existing=await json(location.config,null);
        if(existing && (existing.profile!==this.profile || existing.scope.ownerId!==scope.ownerId || existing.scope.deviceId!==scope.deviceId || existing.scope.agentId!==scope.agentId)) throw Error('Folder belongs to a different runtime or owner');
        if(existing && existing.folder.role!==folder.role) throw Error('Create a new folder when changing its direction');
        if(existing && folder.role==='follow' && JSON.stringify(existing.folder.source)!==JSON.stringify(folder.source)) throw Error('Create a new folder when changing its source');
        await this.authorize(scope);
        for(const dir of [location.source,location.state,location.recovery,location.logs]) await directory(dir);
        await atomic(location.config,JSON.stringify({version:1,profile:this.profile,employeeId:scope.employeeId,scope,folder}));
        if(existing && JSON.stringify(existing.folder.excludes)!==JSON.stringify(folder.excludes)) {
          const receipt=await json(location.receipt,null);
          if(receipt){receipt.revision='';await atomic(location.receipt,JSON.stringify(receipt));}
        }
      }
      // Removing a configuration disables it; source files and receipts are retained.
      await this.authorize(scope);
      await atomic(this.index,JSON.stringify([...others.map(r=>({employeeId:r.employeeId,folderId:r.folder.id})),...folders.map(f=>({employeeId:scope.employeeId,folderId:f.id}))]));
      const enabled=new Set(folders.filter(folder=>folder.enabled).map(folder=>folder.id));
      for(const binding of this.outbound.keys()){const [owner,employee,folder]=JSON.parse(binding);if(owner===scope.ownerId&&employee===scope.employeeId&&!enabled.has(folder))this.outbound.delete(binding);}
      for(const binding of this.sessions.keys()){const [owner,employee,agent,folder]=JSON.parse(binding);if(owner===scope.ownerId&&employee===scope.employeeId&&agent===scope.agentId&&!enabled.has(folder))this.sessions.delete(binding);}
      if(this.timer)await this.refreshWatches(await this.records());
      return this.list(scope);
    });
    this.queue=operation; return operation;
  }
  async list(scope) {
    await this.authorize(scope);
    const records=(await this.records()).filter(r=>r.employeeId===scope.employeeId&&r.scope.ownerId===scope.ownerId&&r.scope.agentId===scope.agentId);
    const budget=await json(path.join(this.root,'.profiles',this.profile+'.sync-budget.json'),{});
    const transferred=budget.day===new Date(this.now()).toISOString().slice(0,10)?budget.bytes||0:0;
    return Promise.all(records.map(async record=>{
      const location=this.locations(scope.employeeId,record.folder.id), receipt=await json(location.receipt,{});
      const stale=receipt.configuration_hash!==hash(JSON.stringify(record.folder));
      return {...record.folder,local_path:record.folder.role==='share'?record.folder.path:location.source,
        status:record.folder.enabled?(this.jobs.has(scope.employeeId+'/'+record.folder.id)?'syncing':stale?'pending':receipt.status||'pending'):'paused',
        message:stale?'':receipt.message||'',revision:receipt.revision||'',last_synced_at:receipt.last_synced_at||'',transferred_bytes:transferred,
        ...(receipt.conflict_paths?{conflict_paths:receipt.conflict_paths}:{}),...(receipt.auth_challenge_id&&!stale?{auth_challenge_id:receipt.auth_challenge_id}:{}),...(receipt.console_url&&!stale?{console_url:receipt.console_url}:{})};
    }));
  }
  async shared(scope,folderId) {
    await this.authorize(scope);
    const record=(await this.records()).find(r=>r.employeeId===scope.employeeId&&r.scope.agentId===scope.agentId&&r.scope.ownerId===scope.ownerId&&r.folder.id===folderId&&r.folder.enabled);
    if(!record) throw Error('Source folder is not shared');
    return record;
  }
  async scan(record) {
    const folder=record.folder, root=path.resolve(folder.path); let names=[];
    try {
      const result=await execFile('git',['-C',root,'rev-parse','--show-toplevel'],{timeout:5000,maxBuffer:4096,windowsHide:true});
      if(path.resolve(result.stdout.trim())!==root) throw Error('Not a repository root');
      const listed=await execFile('git',['-C',root,'ls-files','-z','--cached','--others','--exclude-standard'],{timeout:10000,maxBuffer:8*1024*1024,windowsHide:true});
      names=[...new Set(listed.stdout.split('\0').filter(Boolean))];
    } catch(error) {
      if(error.killed || error.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error;
      const walk=async (dir,prefix='')=>{for(const entry of await fs.readdir(dir,{withFileTypes:true})) {
        const name=prefix+entry.name; if(ignored(name,folder.excludes))continue;
        relative(name); if(entry.isDirectory())await walk(path.join(dir,entry.name),name+'/'); else if(entry.isFile()||entry.isSymbolicLink())names.push(name);else throw Error('Unsupported source filesystem entry');
        if(names.length>MAX_FILES)throw Error('Folder has too many files');
      }};
      await walk(root);
    }
    if(names.length>MAX_FILES)throw Error('Folder has too many files');
    const files=[], seen=new Set();
    for(const name of names.sort()) {
      if(ignored(name,folder.excludes))continue; relative(name);
      const folded=name.normalize('NFC').toLowerCase(); if(seen.has(folded))throw Error('Folder contains filenames that conflict across operating systems'); seen.add(folded);
      let file,stat;
      try {file=await sourceFile(root,name,folder.excludes);stat=await fs.lstat(file);}catch(error){if(error.code==='ENOENT')continue;throw error;}
      if(!stat.isFile()||stat.isSymbolicLink())throw Error('Only regular source files can synchronize');
      if(stat.size>MAX_FILE)throw Error('Source file exceeds 16 MiB: '+name);
      const key=root+'\0'+name, signature=[stat.size,stat.mtimeMs,stat.ctimeMs,stat.ino].join(':');
      let item=this.cache.get(key);
      if(item?.signature!==signature) {
        const {bytes}=await readRegular(file); const blocks=[];
        for(let offset=0;offset<bytes.length;offset+=BLOCK)blocks.push(hash(bytes.subarray(offset,offset+BLOCK)));
        item={signature,file:{path:name,size:bytes.length,hash:hash(bytes),blocks,executable:(stat.mode&0o111)!==0}};
        this.cache.set(key,item);
      }
      files.push(item.file);
    }
    if(this.cache.size>MAX_FILES*2)this.cache.clear();
    return {files,revision:hash(JSON.stringify(files))};
  }
  async locked(record,action) {
    const key=record.employeeId+'/'+record.folder.id,previous=this.locks.get(key)||Promise.resolve();
    const operation=previous.catch(()=>{}).then(async()=>{
      await this.authorize(record.scope);
      const current=await this.shared(record.scope,record.folder.id);
      if(JSON.stringify(current)!==JSON.stringify(record))throw Error('Folder configuration changed');
      const location=this.locations(record.employeeId,record.folder.id);
      let document=this.documents.get(key);
      if(!document){const {FolderDocument}=require('./folder-sync-document.cjs');let bytes;
        const file=path.join(location.state,'document.automerge');
        try{const stat=await fs.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>128*1024*1024)throw Error('Invalid synchronized document');bytes=await fs.readFile(file);}catch(error){if(error.code!=='ENOENT')throw error;}
        document=new FolderDocument(bytes);this.documents.set(key,document);
      }
      const receipt=await json(location.receipt,{files:{}});receipt.files=Object.assign(Object.create(null),receipt.files||{});
      return action({document,receipt,location,root:record.folder.role==='share'?record.folder.path:location.source});
    });
    this.locks.set(key,operation);try{return await operation;}finally{if(this.locks.get(key)===operation)this.locks.delete(key);}
  }
  async persist(context) {
    const bytes=context.document.save();if(bytes.length>128*1024*1024)throw Error('Document history reached its 128 MiB limit; pause and archive this group');
    await atomic(path.join(context.location.state,'document.automerge'),bytes);
    await atomic(context.location.receipt,JSON.stringify(context.receipt));
  }
  async capture(record,context,resolvePaths=[]) {
    const {document,receipt,root}=context;
    const entries=document.entries(),known=new Map(entries.map(item=>[item.entry.path,item])),changes=[];
    const scan=await this.scan({...record,folder:{...record.folder,path:root}}),present=new Set();
    const resolution=new Set(resolvePaths);for(const name of resolution){relative(name);if(!known.get(name)?.versions.length)throw Error('Path has no unresolved conflict: '+name);}
    const member=this.connection?await this.connection(record.scope,record.folder.id):undefined;
    for(const item of scan.files){present.add(item.path);const prior=known.get(item.path);
      if(prior?.versions.length&&!resolution.has(item.path))continue;
      if(!resolution.has(item.path)&&receipt.files[item.path]===item.hash&&prior&&!prior.entry.deleted&&prior.entry.executable===item.executable)continue;
      if(!resolution.has(item.path)&&!Object.hasOwn(receipt.files,item.path)&&prior&&!prior.versions.length&&prior.entry.hash===item.hash){receipt.files[item.path]=item.hash;continue;}
      const {bytes}=await readRegular(await sourceFile(root,item.path,record.folder.excludes));if(hash(bytes)!==item.hash)throw Error('Local file changed while capturing: '+item.path);
      changes.push({entry:{...item,deleted:false},bytes});receipt.files[item.path]=item.hash;
    }
    for(const name of new Set([...Object.keys(receipt.files),...resolution])){
      if(present.has(name)||ignored(name,record.folder.excludes))continue;const prior=known.get(name);
      if(prior?.versions.length&&!resolution.has(name))continue;
      changes.push({entry:{path:name,size:0,hash:'',blocks:[],executable:false,deleted:true},bytes:null});delete receipt.files[name];
    }
    if(document.members().length>16)throw Error('A folder group supports at most 16 devices');
    document.update(changes,member);await this.persist(context);
  }
  async recover(context,name,bytes) {
    if(bytes===null)return;
    const target=path.join(context.location.recovery,hash(name+'\0'+hash(bytes)),...name.split('/'));
    try{await fs.access(target);return;}catch(error){if(error.code!=='ENOENT')throw error;}
    if((context.receipt.recovery_bytes||0)+bytes.length>RECOVERY_BYTES)throw Error('Recovery budget reached; retained versions require review');
    context.receipt.recovery_bytes=(context.receipt.recovery_bytes||0)+bytes.length;
    await atomic(target,bytes);
  }
  async apply(record,context) {
    const {document,receipt,root}=context,entries=document.entries(),folded=new Map(),conflicts=[];
    const priorNames=new Map(Object.entries(receipt.files).map(([name,value])=>[name.normalize('NFC').toLowerCase(),{name,hash:value}]));
    for(const {entry}of entries){relative(entry.path);if(ignored(entry.path,record.folder.excludes)||entry.deleted)continue;
      const normalized=entry.path.normalize('NFC').toLowerCase();if(folded.has(normalized)&&folded.get(normalized)!==entry.path)throw Error('Names conflict across operating systems');folded.set(normalized,entry.path);
    }
    for(const {entry,versions}of entries){const name=entry.path;relative(name);if(ignored(name,record.folder.excludes))continue;
      if(versions.length){for(const version of versions)await this.recover(context,name,document.bytes(version));conflicts.push(name);continue;}
      const alias=folded.get(name.normalize('NFC').toLowerCase());
      if(entry.deleted&&alias&&alias!==name){delete receipt.files[name];continue;}
      const file=await safeFile(root,name,true);let old=null;
      try{old=(await readRegular(file)).bytes;}catch(error){if(error.code!=='ENOENT')throw error;}
      const actual=old===null?null:hash(old);let expected=receipt.files[name]??null,renameFrom;
      const prior=priorNames.get(name.normalize('NFC').toLowerCase());
      if(!entry.deleted&&old!==null&&prior&&prior.name!==name){
        try{const previous=await safeFile(root,prior.name),a=await fs.lstat(previous),b=await fs.lstat(file);
          if(a.dev===b.dev&&a.ino===b.ino){expected=prior.hash;renameFrom=previous;}}
        catch(error){if(error.code!=='ENOENT')throw error;}
      }
      if(actual!==expected){conflicts.push(name);continue;} // Preserve a writer racing the scan.
      if(entry.deleted){if(old!==null){if(JSON.stringify(await this.shared(record.scope,record.folder.id))!==JSON.stringify(record))throw Error('Folder configuration changed');await this.recover(context,name,old);
        if(hash((await readRegular(await safeFile(root,name))).bytes)!==actual){conflicts.push(name);continue;}
        await fs.unlink(file);}delete receipt.files[name];continue;}
      const bytes=document.bytes(entry);
      if(actual!==entry.hash){const capacity=await fs.statfs(root);if(capacity.bavail*capacity.bsize<bytes.length*2+256*1024*1024)throw Error('Insufficient disk headroom');
        if(JSON.stringify(await this.shared(record.scope,record.folder.id))!==JSON.stringify(record))throw Error('Folder configuration changed');await this.recover(context,name,old);
        let current=null;try{current=hash((await readRegular(await safeFile(root,name))).bytes);}catch(error){if(error.code!=='ENOENT')throw error;}
        if(current!==actual){conflicts.push(name);continue;}
        await atomic(file,bytes);
      }
      if(renameFrom){await fs.rename(renameFrom,file);delete receipt.files[prior.name];}
      if(process.platform!=='win32')await fs.chmod(file,entry.executable?0o700:0o600);
      receipt.files[name]=entry.hash;
    }
    receipt.conflict_paths=[...new Set(conflicts)];receipt.status=conflicts.length?'conflict':'current';
    receipt.message=conflicts.length?'Concurrent versions retained in recovery. Explicitly resolve using the intended files.':'';
    receipt.revision=document.heads();receipt.configuration_hash=hash(JSON.stringify(record.folder));receipt.last_synced_at=new Date(this.now()).toISOString();
    await this.persist(context);
  }
  async reserve(bytes,request=false) {
    if(!Number.isInteger(bytes)||bytes<0||bytes>256*1024)throw Error('Invalid transfer allowance');
    const operation=this.budgetQueue.catch(()=>{}).then(async()=>{
      const file=path.join(this.root,'.profiles',this.profile+'.sync-budget.json'),day=new Date(this.now()).toISOString().slice(0,10);
      let budget=await json(file,{day,bytes:0});if(budget.day!==day)budget={day,bytes:0};
      if(budget.bytes+bytes>DAILY_BYTES)throw Error('Daily transfer budget reached; resumes tomorrow');
      if(request&&(budget.requests||0)>=50000)throw Error('Daily request budget reached; resumes tomorrow');
      budget.bytes+=bytes;budget.requests=(budget.requests||0)+(request?1:0);await atomic(file,JSON.stringify(budget));
      await new Promise(resolve=>setTimeout(resolve,bytes/1024));
    });this.budgetQueue=operation;await operation;
  }
  async exchange(scope,input) {
    const record=await this.shared(scope,input.folder_id);
    for(const [key,session]of this.sessions)if(session.expires<this.now())this.sessions.delete(key);
    const binding=JSON.stringify([scope.ownerId,scope.employeeId,scope.agentId,input.folder_id,input.session_id]);
    let session=this.sessions.get(binding);
    if(!session){if(this.sessions.size>=4||input.offset!==0)throw Error('Synchronization session unavailable; retry later');
      session={state:null,incoming:[],size:0,outgoing:null,offset:0,expires:this.now()+600000,busy:false};this.sessions.set(binding,session);
      await this.locked(record,async context=>{await this.capture(record,context);session.state=context.document.initSync();});
    }
    if(session.busy)throw Error('Synchronization session is busy');session.busy=true;
    try {
      if(session.size!==input.offset)throw Error('Synchronization message offset changed');
      const bytes=Buffer.from(input.data,'base64');if(bytes.toString('base64')!==input.data||bytes.length>128*1024||session.size+bytes.length>MAX_MESSAGE)throw Error('Synchronization message exceeds limits');
      await this.reserve(bytes.length,true);session.incoming.push(bytes);session.size+=bytes.length;
      const response=await this.locked(record,async context=>{
        if(input.complete){if(session.size){await this.capture(record,context);session.state=context.document.receive(session.state,Buffer.concat(session.incoming));await this.apply(record,context);}session.incoming=[];session.size=0;}
        if(!session.outgoing&&!session.size){const generated=context.document.generate(session.state);session.state=generated[0];session.outgoing=generated[1];session.offset=0;if(session.outgoing?.length>MAX_MESSAGE)throw Error('Library sync message exceeds 128 MiB');}
        const data=session.outgoing?Buffer.from(session.outgoing.subarray(session.offset,session.offset+128*1024)):Buffer.alloc(0);
        session.offset+=data.length;const complete=!session.outgoing||session.offset===session.outgoing.length;
        if(complete){session.outgoing=null;session.offset=0;}
        await this.reserve(data.length);return {data:data.toString('base64'),complete,idle:data.length===0&&!session.size};
      });session.expires=this.now()+600000;if(response.idle&&input.complete)this.sessions.delete(binding);return response;
    }catch(error){this.sessions.delete(binding);throw error;}finally{session.busy=false;}
  }
  async synchronize(record,peer,authentication) {
    const binding=JSON.stringify([record.scope.ownerId,record.employeeId,record.folder.id,peer]);
    for(const [key,item]of this.outbound)if(item.expires<this.now())this.outbound.delete(key);
    let held=this.outbound.get(binding);
    if(!held){if(this.outbound.size>=4)throw Error('Four partial peer transfers are already active');held={sessionId:crypto.randomUUID(),state:null,outgoing:null,offset:0,incoming:[],received:0,expires:this.now()+600000};this.outbound.set(binding,held);
      await this.locked(record,async context=>{held.state=context.document.initSync();const generated=context.document.generate(held.state);held.state=generated[0];held.outgoing=generated[1];});}
    const {sessionId}=held;let {state,outgoing,offset,incoming,received}=held,transferred=0;
    const pause=()=>{Object.assign(held,{state,outgoing,offset,incoming,received,expires:this.now()+600000});return true;};
    try {
    for(let round=0;round<256;round++) {
      if(this.closed)throw Error('Synchronization stopped');
      const data=outgoing?Buffer.from(outgoing.subarray(offset,offset+128*1024)):Buffer.alloc(0),complete=!outgoing||offset+data.length===outgoing.length;
      if(transferred+data.length>=PASS_BYTES)return pause();
      await this.reserve(data.length,true);transferred+=data.length;
      if(JSON.stringify(await this.shared(record.scope,record.folder.id))!==JSON.stringify(record))throw Error('Folder configuration changed');
      const response=await this.request({...record,folder:{...record.folder,source:peer}},'exchange',{folder_id:peer.folder_id,session_id:sessionId,offset,data:data.toString('base64'),complete},authentication);
      if(typeof response.data!=='string'||typeof response.complete!=='boolean'||typeof response.idle!=='boolean'||response.data.length>174764)throw Error('Invalid synchronization response');
      const bytes=Buffer.from(response.data,'base64');if(bytes.toString('base64')!==response.data||bytes.length>128*1024||received+bytes.length>MAX_MESSAGE)throw Error('Invalid synchronization frame');
      await this.reserve(bytes.length);transferred+=bytes.length;incoming.push(bytes);received+=bytes.length;
      offset+=data.length;if(complete){outgoing=null;offset=0;}
      if(response.complete){if(received)await this.locked(record,async context=>{await this.capture(record,context);state=context.document.receive(state,Buffer.concat(incoming));await this.apply(record,context);});incoming=[];received=0;}
      if(!outgoing&&response.complete){await this.locked(record,async context=>{const generated=context.document.generate(state);state=generated[0];outgoing=generated[1];if(outgoing?.length>MAX_MESSAGE)throw Error('Library sync message exceeds 128 MiB');});if(!outgoing&&response.idle){this.outbound.delete(binding);return false;}}
    }
    return pause();
    }catch(error){this.outbound.delete(binding);throw error;}
  }
  async run(scope,folderId,authentication,resolvePaths=[]) {
    const key=scope.employeeId+'/'+folderId;if(this.closed)throw Error('Synchronization stopped');
    if(this.jobs.has(key))return this.jobs.get(key);if(this.jobs.size>=2)throw Error('Two folder transfers are already active');
    const job=this.sync(scope,folderId,authentication,resolvePaths).finally(()=>this.jobs.delete(key));this.jobs.set(key,job);return job;
  }
  async sync(scope,folderId,authentication,resolvePaths) {
    const record=await this.shared(scope,folderId),location=this.locations(scope.employeeId,folderId);
    try {
      let members,initialRevision;
      await this.locked(record,async context=>{initialRevision=context.receipt.revision;await this.capture(record,context,resolvePaths);members=context.document.members();});
      const unique=new Map();if(record.folder.source)unique.set(JSON.stringify(record.folder.source),record.folder.source);
      for(const member of members){if(member.device_id===scope.deviceId&&member.agent_id===scope.agentId&&member.folder_id===folderId)continue;
        if(!id(member.agent_id)||!id(member.folder_id)||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(member.device_id||'')||!/^[a-f0-9]{64}$/.test(member.identity_fingerprint||''))throw Error('Invalid synchronized peer');
        unique.set(JSON.stringify(member),member);
      }
      if(unique.size>16)throw Error('A folder group supports at most 16 devices');
      const failures=[];let connected=0,pending=false;
      for(const peer of unique.values()){try{pending=await this.synchronize(record,peer,authentication)||pending;connected++;}catch(error){failures.push(error);}}
      if(failures.length&&!connected)throw failures[0];
      await this.locked(record,async context=>{await this.apply(record,context);context.receipt.failures=0;context.receipt.retry_at=0;
        if(initialRevision===context.document.heads()&&!failures.length&&!pending){context.receipt.idle_passes=Math.min(4,(context.receipt.idle_passes||0)+1);context.receipt.retry_at=this.now()+Math.min(300000,30000*2**context.receipt.idle_passes);}else context.receipt.idle_passes=0;
        if((failures.length||pending)&&context.receipt.status!=='conflict'){context.receipt.status='pending';context.receipt.message=pending?'Partial library messages resume on the next pass.':failures.length+' peer connection(s) unavailable; connected peers synchronized.';}
        delete context.receipt.auth_challenge_id;delete context.receipt.console_url;await this.persist(context);});
    } catch(error) {
      const receipt=await json(location.receipt,{});receipt.status=/budget/i.test(error.message)?'limited':'blocked';receipt.message=error.message;
      receipt.failures=Math.min(8,(receipt.failures||0)+1);receipt.retry_at=/daily.*budget/i.test(error.message)?(Math.floor(this.now()/86400000)+1)*86400000:this.now()+Math.min(300000,30000*2**receipt.failures)+Math.floor(Math.random()*5000);
      if(error.code==='MODEL_AUTHENTICATION_REQUIRED'){receipt.message='Complete the peer computer’s existing Remote Access verification, then sync again.';if(error.challengeId)receipt.auth_challenge_id=error.challengeId;if(error.consoleUrl)receipt.console_url=error.consoleUrl;}
      await atomic(location.receipt,JSON.stringify(receipt));
    }
  }
  async refreshWatches(records){
    const active=new Set();
    for(const record of records.filter(item=>item.folder.enabled)){
      try{await this.authorize(record.scope);}catch{continue;}
      const key=record.employeeId+'/'+record.folder.id,signature=hash(JSON.stringify(record));active.add(key);
      if(this.watches.get(key)?.signature===signature)continue;this.watches.get(key)?.watcher.close();
      const root=record.folder.role==='share'?record.folder.path:this.locations(record.employeeId,record.folder.id).source;
      try{const watcher=require('node:fs').watch(root,{recursive:true,persistent:false},(_event,name)=>{
        if(name){const relativeName=String(name).split(path.sep).join('/');if(ignored(relativeName,record.folder.excludes))return;}
        this.dirty.add(key);this.wake();
      });watcher.on('error',()=>{watcher.close();this.watches.delete(key);});this.watches.set(key,{watcher,signature});}catch{} // Polling remains available when native watching is unsupported.
    }
    for(const [key,item]of this.watches)if(!active.has(key)){item.watcher.close();this.watches.delete(key);this.dirty.delete(key);}
  }
  wake(){clearTimeout(this.wakeTimer);this.wakeTimer=setTimeout(()=>{if(this.closed)return;if(this.ticking){this.wake();return;}
    this.ticking=this.tick().catch(()=>{}).finally(()=>{this.ticking=null;});},500);this.wakeTimer.unref();}
  async tick(){const records=await this.records();if(this.timer)await this.refreshWatches(records);for(const record of records){if(this.closed)break;if(record.folder.enabled){
    const key=record.employeeId+'/'+record.folder.id,receipt=await json(this.locations(record.employeeId,record.folder.id).receipt,{});
    const dailyBlocked=/Daily .*budget/i.test(receipt.message||'')&&(receipt.retry_at||0)>this.now();
    if(!dailyBlocked&&(this.dirty.has(key)||(receipt.retry_at||0)<=this.now())&&!this.jobs.has(key)){this.dirty.delete(key);await this.run(record.scope,record.folder.id).catch(()=>{});}
  }}}
  start(){if(this.timer)return;this.closed=false;this.timer=setInterval(()=>this.wake(),30000+Math.floor(Math.random()*5000));this.timer.unref();this.wake();}
  stop(){this.closed=true;clearInterval(this.timer);clearTimeout(this.wakeTimer);this.timer=null;for(const {watcher}of this.watches.values())watcher.close();this.watches.clear();this.sessions.clear();this.outbound.clear();}
}
module.exports={FolderSyncCore,BLOCK,hash,ignored,relative};
