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
const MAX_BATCH = 256 * 1024;
const DAILY_BYTES = 512 * 1024 * 1024;
const PASS_BYTES = 16 * 1024 * 1024;
const RECOVERY_BYTES = 256 * 1024 * 1024;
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
  if (parts.some(part => excludedNames.has(part) || /^\.env(?:\.|$)/i.test(part) || /\.(?:pem|key|p12|p8|keystore|jks|mobileprovision|sqlite(?:-.*)?|log|tsbuildinfo|tvm)$/i.test(part))) return true;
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
  constructor({profile, root = path.join(os.homedir(),'.aglit-ai','folder-sync'), authorize, request, now = Date.now}) {
    this.root=path.resolve(root); this.profile=hash(profile); this.authorize=authorize; this.request=request; this.now=now;
    this.index=path.join(this.root,'.profiles',this.profile+'.json'); this.jobs=new Map(); this.snapshots=new Map(); this.cache=new Map(); this.closed=false;
    this.queue=Promise.resolve();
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
      this.snapshots.clear();
      return this.list(scope);
    });
    this.queue=operation; return operation;
  }
  async list(scope) {
    await this.authorize(scope);
    const records=(await this.records()).filter(r=>r.employeeId===scope.employeeId&&r.scope.ownerId===scope.ownerId&&r.scope.agentId===scope.agentId);
    return Promise.all(records.map(async record=>{
      const location=this.locations(scope.employeeId,record.folder.id), receipt=await json(location.receipt,{});
      const stale=receipt.configuration_hash!==hash(JSON.stringify(record.folder));
      return {...record.folder,local_path:record.folder.role==='share'?record.folder.path:location.source,
        status:record.folder.enabled?(this.jobs.has(scope.employeeId+'/'+record.folder.id)?'syncing':record.folder.role==='share'?'sharing':stale?'pending':receipt.status||'pending'):'paused',
        message:stale?'':receipt.message||'',revision:receipt.revision||'',last_synced_at:receipt.last_synced_at||'',transferred_bytes:receipt.transferred_bytes||0,
        ...(receipt.auth_challenge_id&&!stale?{auth_challenge_id:receipt.auth_challenge_id}:{}),...(receipt.console_url&&!stale?{console_url:receipt.console_url}:{})};
    }));
  }
  async shared(scope,folderId) {
    await this.authorize(scope);
    const record=(await this.records()).find(r=>r.employeeId===scope.employeeId&&r.scope.agentId===scope.agentId&&r.scope.ownerId===scope.ownerId&&r.folder.id===folderId&&r.folder.enabled&&r.folder.role==='share');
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
  async manifest(scope,input) {
    if((this.manifests||0)>=2)throw Error('Source is already serving two manifests; retry later');
    this.manifests=(this.manifests||0)+1;
    try{return await this.serveManifest(scope,input);}finally{this.manifests--;}
  }
  async serveManifest(scope,input) {
    const record=await this.shared(scope,input.folder_id);
    let snapshot=input.snapshot_id&&this.snapshots.get(input.snapshot_id);
    if(snapshot && (snapshot.owner!==JSON.stringify(scope)||snapshot.folder!==input.folder_id||snapshot.expires<this.now()))snapshot=null;
    if(input.snapshot_id&&!snapshot)throw Error('Snapshot expired; retry synchronization');
    if(!snapshot) {
      const result=await this.scan(record); await this.authorize(scope);
      if(result.revision===input.known_revision)return {revision:result.revision,unchanged:true,files:[],snapshot_id:'',next_cursor:null};
      if(this.snapshots.size>=4)this.snapshots.delete(this.snapshots.keys().next().value);
      snapshot={...result,id:crypto.randomUUID(),owner:JSON.stringify(scope),folder:input.folder_id,expires:this.now()+300000}; this.snapshots.set(snapshot.id,snapshot);
    }
    const cursor=input.cursor||0;
    if(!Number.isInteger(cursor)||cursor<0||cursor>snapshot.files.length)throw Error('Invalid manifest cursor');
    let bytes=0,end=cursor;
    while(end<snapshot.files.length&&end<cursor+256) {const size=Buffer.byteLength(JSON.stringify(snapshot.files[end]));if(bytes+size>MAX_BATCH)break;bytes+=size;end++;}
    return {revision:snapshot.revision,unchanged:false,snapshot_id:snapshot.id,files:snapshot.files.slice(cursor,end),next_cursor:end<snapshot.files.length?end:null};
  }
  async blocks(scope,input) {
    if((this.exports||0)>=2)throw Error('Source is already serving two transfers; retry later');
    this.exports=(this.exports||0)+1;
    try{return await this.serveBlocks(scope,input);}finally{this.exports--;}
  }
  async serveBlocks(scope,input) {
    const record=await this.shared(scope,input.folder_id), snapshot=this.snapshots.get(input.snapshot_id);
    if(!snapshot||snapshot.owner!==JSON.stringify(scope)||snapshot.folder!==input.folder_id||snapshot.expires<this.now())throw Error('Snapshot expired');
    if(!Array.isArray(input.blocks)||!input.blocks.length||input.blocks.length>64)throw Error('Invalid block request');
    let size=0;const result=[];
    for(const block of input.blocks) {
      const item=snapshot.files.find(f=>f.path===block.path);
      if(!item||!Number.isInteger(block.index)||block.index<0||block.index>=item.blocks.length)throw Error('Invalid source block');
      if(ignored(item.path,record.folder.excludes))throw Error('Source exclusions changed');
      const {bytes}=await readRegular(await sourceFile(path.resolve(record.folder.path),item.path,record.folder.excludes));
      const content=bytes.subarray(block.index*BLOCK,(block.index+1)*BLOCK);
      if(hash(bytes)!==item.hash||hash(content)!==item.blocks[block.index])throw Error('Source changed; retry synchronization');
      size+=content.length;if(size>MAX_BATCH)throw Error('Block batch exceeds transfer limits');
      result.push({...block,data:content.toString('base64')});
    }
    // A source-side budget cannot be bypassed by restarting a follower, adding
    // folders, or issuing parallel requests through the relay.
    const charge=this.queue.catch(()=>{}).then(async()=>{
      await this.authorize(scope);
      const file=path.join(this.root,'.profiles',this.profile+'.export-budget.json');
      const date=new Date(this.now()).toISOString().slice(0,10);
      let budget=await json(file,{date,bytes:0});if(budget.date!==date)budget={date,bytes:0};
      if(!Number.isSafeInteger(budget.bytes)||budget.bytes<0||budget.bytes+size>DAILY_BYTES)throw Error('Source transfer budget reached; retry later');
      budget.bytes+=size;await atomic(file,JSON.stringify(budget));
      await new Promise(resolve=>setTimeout(resolve,size/1024));
      await this.authorize(scope);
      if(JSON.stringify(await this.shared(scope,input.folder_id))!==JSON.stringify(record))throw Error('Source sharing configuration changed');
    });
    this.queue=charge;await charge;return {blocks:result};
  }
  async run(scope,folderId,authentication) {
    const key=scope.employeeId+'/'+folderId;
    if(this.closed)throw Error('Synchronization stopped');
    if(this.jobs.has(key))return this.jobs.get(key);
    if(this.jobs.size>=2)throw Error('Two folder transfers are already active; try again shortly');
    const job=this.follow(scope,folderId,authentication).finally(()=>this.jobs.delete(key));this.jobs.set(key,job);return job;
  }
  async follow(scope,folderId,authentication) {
    await this.authorize(scope);
    const record=(await this.records()).find(r=>r.employeeId===scope.employeeId&&r.scope.ownerId===scope.ownerId&&r.scope.agentId===scope.agentId&&r.folder.id===folderId);
    if(!record||!record.folder.enabled)throw Error('Folder is paused or removed');
    if(record.folder.role==='share')return;
    const location=this.locations(scope.employeeId,folderId);
    let receipt=await json(location.receipt,{files:{}}); receipt.files=Object.assign(Object.create(null),receipt.files||{});
    const configurationHash=hash(JSON.stringify(record.folder));
    if(receipt.configuration_hash!==configurationHash)receipt.revision='';
    receipt.configuration_hash=configurationHash;delete receipt.auth_challenge_id;delete receipt.console_url;
    const date=new Date(this.now()).toISOString().slice(0,10);
    if(receipt.budget_date!==date){receipt.budget_date=date;receipt.transferred_bytes=0;}
    let transferred=0;
    const current=async()=>{
      if(this.closed)throw Error('Synchronization stopped');await this.authorize(scope);
      const next=await json(location.config,null);
      const index=await json(this.index,[]);
      if(!next||JSON.stringify(next)!==JSON.stringify(record)||!index.some(k=>k.employeeId===scope.employeeId&&k.folderId===folderId))throw Error('Synchronization configuration changed');
    };
    const request=async(operation,input)=>{await current();const result=await this.request(record,operation,input,authentication);await current();return result;};
    const recover=async(name,bytes)=>{
      if((receipt.recovery_bytes||0)+bytes.length>RECOVERY_BYTES)throw Error('Recovery storage limit reached; retained versions need review before syncing');
      await atomic(path.join(location.recovery,crypto.randomUUID(),...name.split('/')),bytes);
      receipt.recovery_bytes=(receipt.recovery_bytes||0)+bytes.length;
      await atomic(location.receipt,JSON.stringify(receipt));
    };
    try {
      // A matching source revision does not mean the local working copy is
      // unchanged. Check known files before accepting a no-change response.
      let localDirty=false;
      for(const [name,previous]of Object.entries(receipt.files)) {
        if(ignored(name,record.folder.excludes))continue;
        let actual=null;
        try{actual=hash((await readRegular(await safeFile(location.source,name))).bytes);}catch(error){if(error.code!=='ENOENT')throw error;}
        if(actual!==previous)localDirty=true;
      }
      const files=[];let snapshot='',cursor=0,revision='';
      do {
        const page=await request('manifest',{folder_id:record.folder.source.folder_id,...(snapshot?{snapshot_id:snapshot,cursor}:{known_revision:localDirty?'':receipt.revision||''})});
        if(page.unchanged){receipt.status='current';receipt.message='';receipt.failures=0;receipt.retry_at=0;receipt.last_synced_at=new Date(this.now()).toISOString();await atomic(location.receipt,JSON.stringify(receipt));return;}
        if(typeof page.snapshot_id!=='string'||!/^[a-f0-9]{64}$/.test(page.revision)||!Array.isArray(page.files)||page.files.length>256||page.next_cursor!==null&&(!Number.isInteger(page.next_cursor)||page.next_cursor<=cursor))throw Error('Invalid source manifest');
        if(snapshot&&(page.snapshot_id!==snapshot||page.revision!==revision))throw Error('Source snapshot changed');
        snapshot=page.snapshot_id;revision=page.revision;files.push(...page.files);cursor=page.next_cursor;
        if(files.length>MAX_FILES)throw Error('Source manifest exceeds limits');
      }while(cursor!==null);
      const seen=new Set();
      for(const item of files) {
        relative(item.path);const folded=item.path.normalize('NFC').toLowerCase();if(seen.has(folded))throw Error('Conflicting source filenames');seen.add(folded);
        if(!Number.isSafeInteger(item.size)||item.size<0||item.size>MAX_FILE||!/^[a-f0-9]{64}$/.test(item.hash)||!Array.isArray(item.blocks)||item.blocks.length!==Math.ceil(item.size/BLOCK)||item.blocks.some(b=>!/^[a-f0-9]{64}$/.test(b))||typeof item.executable!=='boolean')throw Error('Invalid source file');
      }
      // A partially applied pass must never retain the prior complete revision.
      // Otherwise a source revert could incorrectly accept a mixed working tree.
      receipt.revision='';await atomic(location.receipt,JSON.stringify(receipt));
      const incoming=new Set(), prefetched=new Map();
      const folded = name => name.normalize('NFC').toLowerCase();
      const previousNames = new Map(Object.keys(receipt.files).map(name=>[folded(name),name]));
      const incomingNames = new Map(files.map(item=>[folded(item.path),item.path]));
      const fetchBlocks=async batch=>{
        const expected=batch.reduce((sum,block)=>sum+Math.min(BLOCK,block.size-block.index*BLOCK),0);
        if(transferred+expected>PASS_BYTES)throw Error('Transfer pass budget reached; remaining files will resume later');
        if(receipt.transferred_bytes+expected>DAILY_BYTES)throw Error('Daily transfer budget reached; resumes tomorrow');
        receipt.transferred_bytes+=expected;transferred+=expected;await atomic(location.receipt,JSON.stringify(receipt));
        const response=await request('blocks',{folder_id:record.folder.source.folder_id,snapshot_id:snapshot,blocks:batch.map(({path,index})=>({path,index}))});
        if(!Array.isArray(response.blocks)||response.blocks.length!==batch.length)throw Error('Invalid block response');
        for(let b=0;b<batch.length;b++) {
          const block=response.blocks[b],want=batch[b];
          if(block.path!==want.path||block.index!==want.index||typeof block.data!=='string'||block.data.length>Math.ceil(BLOCK/3)*4)throw Error('Invalid block response');
          const bytes=Buffer.from(block.data,'base64');
          if(bytes.toString('base64')!==block.data||bytes.length!==Math.min(BLOCK,want.size-want.index*BLOCK)||hash(bytes)!==want.hash)throw Error('Source block integrity check failed');
          prefetched.set(block.path+'\0'+block.index,bytes);
        }
        await new Promise(resolve=>setTimeout(resolve,expected/1024));
      };
      for(let fileIndex=0;fileIndex<files.length;fileIndex++) {
        const item=files[fileIndex];
        incoming.add(item.path);if(ignored(item.path,record.folder.excludes))continue;
        const file=await safeFile(location.source,item.path,true);
        let old=Buffer.alloc(0),exists=false;
        try {old=(await readRegular(file)).bytes;exists=true;}catch(error){if(error.code!=='ENOENT')throw error;}
        let previous=receipt.files[item.path]; const oldHash=exists?hash(old):null;
        const alias=previousNames.get(folded(item.path));
        if(!previous&&exists&&alias&&alias!==item.path) {
          const a=await fs.lstat(await safeFile(location.source,alias)), b=await fs.lstat(file);
          if(a.dev===b.dev&&a.ino===b.ino)previous=receipt.files[alias];
        }
        if(oldHash===item.hash){await current();if(process.platform!=='win32')await fs.chmod(file,item.executable?0o700:0o600);receipt.files[item.path]=item.hash;continue;}
        if(exists && (!previous||previous!==oldHash) || !exists && previous)throw Error('Local edits need reconciliation: '+item.path);
        const chunks=[];
        for(let index=0;index<item.blocks.length;index++) {
          const chunk=old.subarray(index*BLOCK,(index+1)*BLOCK);
          chunks.push(chunk.length===Math.min(BLOCK,item.size-index*BLOCK)&&hash(chunk)===item.blocks[index]?chunk:null);
        }
        // Batch small files together, rather than making a tunnel request for
        // every source file. Keep prefetch bounded to one 256 KiB response.
        if(chunks.some((chunk,index)=>!chunk&&!prefetched.has(item.path+'\0'+index))) {
          const batch=[];let expected=0;
          prefetch:for(let next=fileIndex;next<files.length;next++) {
            const candidate=files[next];if(ignored(candidate.path,record.folder.excludes))continue;
            let local=Buffer.alloc(0),present=false;
            try{local=(await readRegular(await safeFile(location.source,candidate.path))).bytes;present=true;}catch(error){if(error.code!=='ENOENT')throw error;}
            const localHash=present?hash(local):null, known=receipt.files[candidate.path];
            if(localHash===candidate.hash)continue;
            if(present&&(!known||known!==localHash)||!present&&known)break;
            for(let index=0;index<candidate.blocks.length;index++) {
              const localBlock=local.subarray(index*BLOCK,(index+1)*BLOCK), key=candidate.path+'\0'+index;
              if(prefetched.has(key)||hash(localBlock)===candidate.blocks[index])continue;
              const length=Math.min(BLOCK,candidate.size-index*BLOCK);
              if(expected+length>MAX_BATCH||batch.length>=64)break prefetch;
              batch.push({path:candidate.path,index,size:candidate.size,hash:candidate.blocks[index]});expected+=length;
            }
          }
          if(batch.length)await fetchBlocks(batch);
        }
        for(let index=0;index<chunks.length;index++) {
          const key=item.path+'\0'+index;
          if(!chunks[index]&&prefetched.has(key)){chunks[index]=prefetched.get(key);prefetched.delete(key);}
        }
        for(let offset=0;offset<chunks.length;) {
          const batch=[];let expected=0;
          while(offset<chunks.length&&batch.length<64) {const index=offset++;if(chunks[index])continue;const length=Math.min(BLOCK,item.size-index*BLOCK);if(expected+length>MAX_BATCH){offset--;break;}batch.push({path:item.path,index});expected+=length;}
          if(!batch.length)continue;
          await fetchBlocks(batch.map(block=>({...block,size:item.size,hash:item.blocks[block.index]})));
          for(const block of batch){const key=item.path+'\0'+block.index;chunks[block.index]=prefetched.get(key);prefetched.delete(key);}
        }
        const bytes=Buffer.concat(chunks);if(bytes.length!==item.size||hash(bytes)!==item.hash)throw Error('Source file integrity check failed');
        const capacity=await fs.statfs(location.source);
        if(capacity.bavail*capacity.bsize<bytes.length*2+256*1024*1024)throw Error('Insufficient disk headroom for safe synchronization');
        await current();await safeFile(location.source,item.path,true);
        let latest=null;try{latest=hash((await readRegular(file)).bytes);}catch(error){if(error.code!=='ENOENT')throw error;}
        if(latest!==oldHash)throw Error('Local edits need reconciliation: '+item.path);
        if(exists)await recover(item.path,old);
        await atomic(file,bytes);
        if(process.platform!=='win32')await fs.chmod(file,item.executable?0o700:0o600);
        receipt.files[item.path]=item.hash;await atomic(location.receipt,JSON.stringify(receipt));
      }
      for(const [name,previous]of Object.entries(receipt.files)) {
        if(incoming.has(name)||ignored(name,record.folder.excludes))continue;
        const file=await safeFile(location.source,name);let bytes;
        try{bytes=(await readRegular(file)).bytes;}catch(error){if(error.code==='ENOENT'){delete receipt.files[name];continue;}throw error;}
        const alias=incomingNames.get(folded(name));
        if(alias&&alias!==name&&receipt.files[alias]) {
          const target=await safeFile(location.source,alias),a=await fs.lstat(file),b=await fs.lstat(target);
          if(a.dev===b.dev&&a.ino===b.ino) {
            if(hash(bytes)!==receipt.files[alias])throw Error('Local edits need reconciliation: '+alias);
            await current();await fs.rename(file,target);delete receipt.files[name];continue;
          }
        }
        if(hash(bytes)!==previous)throw Error('Local edits conflict with a source deletion: '+name);
        await current();await recover(name,bytes);
        await safeFile(location.source,name);if(hash((await readRegular(file)).bytes)!==previous)throw Error('Local edits conflict with a source deletion: '+name);
        await fs.unlink(file);delete receipt.files[name];await atomic(location.receipt,JSON.stringify(receipt));
      }
      receipt={...receipt,revision,status:'current',message:'',failures:0,retry_at:0,last_synced_at:new Date(this.now()).toISOString()};
    }catch(error){receipt.status=/Local edits/.test(error.message)?'conflict':/budget/.test(error.message)?'limited':'blocked';receipt.message=error.message;
      receipt.failures=Math.min(8,(receipt.failures||0)+1);
      receipt.retry_at=/daily.*budget/i.test(error.message)?(Math.floor(this.now()/86400000)+1)*86400000:
        this.now()+(/pass budget/.test(error.message)?30000:Math.min(300000,30000*2**receipt.failures))+Math.floor(Math.random()*5000);
      if(error.code==='MODEL_AUTHENTICATION_REQUIRED'){receipt.message='Complete the source computer’s existing Remote Access verification, then sync again.';if(error.challengeId)receipt.auth_challenge_id=error.challengeId;if(error.consoleUrl)receipt.console_url=error.consoleUrl;}}
    await atomic(location.receipt,JSON.stringify(receipt));
  }
  async tick(){for(const record of await this.records()){if(this.closed)break;if(record.folder.enabled&&record.folder.role==='follow'){
    const receipt=await json(this.locations(record.employeeId,record.folder.id).receipt,{});
    if((receipt.retry_at||0)<=this.now())await this.run(record.scope,record.folder.id).catch(()=>{});
  }}}
  start(){if(this.timer)return;this.closed=false;this.timer=setInterval(()=>{if(!this.ticking){this.ticking=this.tick().catch(()=>{}).finally(()=>{this.ticking=null;});}},30000+Math.floor(Math.random()*5000));this.timer.unref();}
  stop(){this.closed=true;clearInterval(this.timer);this.timer=null;}
}
module.exports={FolderSyncCore,BLOCK,hash,ignored,relative};
