'use strict';
// Nx's supported HTTP protocol; job-local L1, private persistent L2. No age TTL.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const {pipeline}=require('node:stream/promises');
const {Transform}=require('node:stream');
const GiB=1024**3,capacity=8*GiB,reserve=25*GiB,maxEntry=2*GiB;
const hashPattern=/^[0-9]{1,20}$/;
function directory(dir){
 fs.mkdirSync(dir,{recursive:true,mode:0o700});const s=fs.lstatSync(dir);
 if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(dir)!==dir||(process.getuid&&(s.uid!==process.getuid()||(s.mode&0o077)!==0)))throw Error('Private cache directory unavailable');
}
function regular(file,max=Infinity){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{const s=fs.fstatSync(fd);if(!s.isFile()||s.size>max||fs.realpathSync(file)!==file)throw Error('Invalid cache file');return {fd,stat:s};}catch(e){fs.closeSync(fd);throw e;}
}
async function validateArchive(file){
 const source=fs.createReadStream(file),unzip=require('node:zlib').createGunzip();source.pipe(unzip);
 let buffer=Buffer.alloc(0),remaining=0,padding=0,current,total=0,headers=0,code=false,terminal=false,longName,longLink,ended=false;
 const text=b=>b.toString('utf8').split('\0')[0];
 const safe=name=>typeof name==='string'&&!name.includes('\\')&&!name.includes(':')&&!name.startsWith('/')&&!name.split('/').includes('..');
 const finish=()=>{
  if(current.kind==='L')longName=text(Buffer.concat(current.parts));
  if(current.kind==='K')longLink=text(Buffer.concat(current.parts));
  if(current.kind==='0'&&current.name==='code'){if(current.size!==4||!Buffer.concat(current.parts).equals(Buffer.alloc(4)))throw Error('Only successful task artifacts can be cached');code=true;}
  if(current.kind==='0'&&current.name==='terminalOutput')terminal=true;
 };
 try{for await(const chunk of unzip){
  total+=chunk.length;if(total>10*GiB)throw Error('Expanded cache exceeds limit');buffer=Buffer.concat([buffer,chunk]);
  while(buffer.length){
   if(remaining){const n=Math.min(remaining,buffer.length);if(current.collect)current.parts.push(Buffer.from(buffer.subarray(0,n)));buffer=buffer.subarray(n);remaining-=n;if(!remaining)finish();continue;}
   if(padding){const n=Math.min(padding,buffer.length);buffer=buffer.subarray(n);padding-=n;continue;}
   if(buffer.length<512)break;
   const h=buffer.subarray(0,512);buffer=buffer.subarray(512);
   if(h.every(byte=>byte===0)){ended=true;continue;}
   if(ended||++headers>250000)throw Error('Invalid cache archive tail');
   const octal=b=>{const t=text(b).trim();if(!/^[0-7]+$/.test(t))throw Error('Invalid archive number');return parseInt(t,8);};
   const checksum=octal(h.subarray(148,156));let sum=0;for(let n=0;n<512;n++)sum+=n>=148&&n<156?32:h[n];if(sum!==checksum)throw Error('Invalid archive checksum');
   const kind=String.fromCharCode(h[156]||48),size=octal(h.subarray(124,136));
   let name=text(h.subarray(0,100)),link=text(h.subarray(157,257));
   if(text(h.subarray(257,263))==='ustar'){const prefix=text(h.subarray(345,500));if(prefix)name=prefix+'/'+name;}
   if(!['0','5','1','2','L','K'].includes(kind)||size>8*GiB)throw Error('Unsupported cache archive entry');
   if(['L','K'].includes(kind)){if(size>65536)throw Error('Archive path exceeds limit');}
   else{
    name=longName??name;link=longLink??link;longName=longLink=undefined;
    if(!safe(name)||(!name||name==='.'||name==='./')&&kind!=='5')throw Error('Unsafe archive path');
    if(['1','2'].includes(kind)){
     if(!link||link.startsWith('/')||link.includes('\\')||link.includes(':'))throw Error('Unsafe archive link');
     const dest=path.posix.normalize(kind==='2'?path.posix.join(path.posix.dirname(name),link):link);if(!safe(dest))throw Error('Archive link escapes outputs');
    }
    if(['code','terminalOutput'].includes(name)&&kind!=='0'||name==='terminalOutput'&&size>16*1024**2)throw Error('Invalid cache metadata');
   }
   current={name,kind,size,collect:['L','K'].includes(kind)||name==='code',parts:[]};remaining=size;padding=(512-size%512)%512;if(!remaining)finish();
  }
 }
 if(remaining||padding||buffer.some(byte=>byte!==0)||longName||longLink||!code||!terminal||!ended)throw Error('Incomplete cache archive');
 }finally{source.destroy();unzip.destroy();}
}
async function startPipelineCache(config,job,log=()=>{},{lane}={}){
 if(!['build','resource-release'].includes(job.action)||! /^[a-f0-9-]{36}$/.test(job.id)||! /^[a-f0-9]{40}$/.test(job.sha))throw Error('Invalid cache job binding');
 // The caller must already own the native target/ABI lane. A process-wide
 // platform cache lock made unrelated parallel builds silently lose caching.
 const expected=require('./pipeline-build-lane.cjs').resolveLanePaths(config,job);
 if(!lane||lane.lane!==expected.lane||lane.cache!==expected.cache||fs.realpathSync(lane.cache)!==lane.cache)throw Error('Owned build cache lane required');
 const owner=JSON.parse(fs.readFileSync(path.join(lane.lane,'.build-lock','owner.json')));
 if(owner.jobId!==job.id||owner.source!==job.sha||owner.pid!==process.pid)throw Error('Original cache lane ownership changed');
 const scope=process.platform+'-'+process.arch+'-node'+process.versions.node.split('.')[0];
 const root=path.join(lane.cache,'durable-nx-v2',scope),localBase=path.join(lane.cache,'nx-local');
 directory(root);directory(localBase);
 const lock=path.join(root,'.owner.json');let lockFd,orphanJob;
 try{lockFd=fs.openSync(lock,'wx',0o600);}catch(error){
  if(error.code!=='EEXIST')throw error;
  const old=regular(lock,2048);let owner;try{owner=JSON.parse(fs.readFileSync(old.fd,'utf8'));}finally{fs.closeSync(old.fd);}
  if(!Number.isSafeInteger(owner.pid)||owner.pid<=0||! /^[a-f0-9-]{36}$/.test(owner.jobId))throw Error('Cache ownership unknown');
  try{process.kill(owner.pid,0);throw Error('Cache already owned');}catch(e){if(e.code!=='ESRCH')throw e;}
  orphanJob=owner.jobId;fs.unlinkSync(lock);lockFd=fs.openSync(lock,'wx',0o600);
 }
 const ownerRecord=JSON.stringify({pid:process.pid,jobId:job.id})+'\n';
 const releaseLock=()=>{if(fs.readFileSync(lock,'utf8')===ownerRecord)fs.unlinkSync(lock);};
 try{fs.writeFileSync(lockFd,ownerRecord);}finally{fs.closeSync(lockFd);}
 if(orphanJob)for(const [base,prefix]of [[root,'.incoming-'+orphanJob+'-'],[localBase,orphanJob+'-']])try{
  const names=fs.readdirSync(base);if(names.length>10000)continue;
  for(const name of names.filter(n=>n.startsWith(prefix))){const dir=path.join(base,name),stat=fs.lstatSync(dir);if(stat.isDirectory()&&!stat.isSymbolicLink()&&fs.realpathSync(dir)===dir)fs.rmSync(dir,{recursive:true});}
 }catch{} // Preserve unreadable remnants; cache failure must not block a release.
 let local;try{local=fs.mkdtempSync(path.join(localBase,job.id+'-'));}catch(error){releaseLock();throw error;}
 const token=crypto.randomBytes(32).toString('hex');
 const counters={hits:0,misses:0,stores:0,evictions:0},active=new Set();
 let stopped=false,reserved=0;const inflight=new Set();
 const emit=value=>log(JSON.stringify({pipelineDurableCache:{jobId:job.id,scope,target:path.relative(expected.root,expected.lane),...value}}));
 const entry=hash=>{
  const dir=path.join(root,hash),s=fs.lstatSync(dir);
  if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(dir)!==dir||fs.readdirSync(dir).sort().join(',')!=='artifact.tar.gz,receipt.json')throw Error('Invalid cache entry');
  const file=regular(path.join(dir,'receipt.json'),2048);let receipt;
  try{receipt=JSON.parse(fs.readFileSync(file.fd,'utf8'));}finally{fs.closeSync(file.fd);}
  if(receipt.version!==1||receipt.scope!==scope||receipt.inputHash!==hash||! /^[a-f0-9]{64}$/.test(receipt.sha256)||!Number.isSafeInteger(receipt.bytes)||receipt.bytes<=0||receipt.bytes>maxEntry)throw Error('Invalid cache receipt');
  const blob=regular(path.join(dir,'artifact.tar.gz'),maxEntry);const bytes=blob.stat.size;fs.closeSync(blob.fd);
  if(bytes!==receipt.bytes)throw Error('Invalid cache size');
  return {dir,receipt,accessedAt:s.mtimeMs};
 };
 const admit=bytes=>{
  const names=fs.readdirSync(root);if(names.length>10000)return false;
  const entries=[];
  for(const hash of names.filter(name=>hashPattern.test(name)))try{entries.push({hash,...entry(hash)});}catch{} // Unknown files are preserved.
  let size=entries.reduce((n,e)=>n+e.receipt.bytes,0);
  const free=()=>{const s=fs.statfsSync(root);return Number(s.bavail)*Number(s.bsize);};
  // Preserve useful entries if unrelated disk use makes this upload impossible.
  // Evicting the entire cache cannot recover space it never occupied.
  const reclaimable=entries.filter(e=>!active.has(e.hash)).reduce((n,e)=>n+e.receipt.bytes,0);
  if(free()+reclaimable-reserved-bytes<reserve)return false;
  for(const e of entries.sort((a,b)=>a.accessedAt-b.accessedAt)){
   if(size+reserved+bytes<=capacity&&free()-reserved-bytes>=reserve)break;
   if(active.has(e.hash))continue;
   fs.rmSync(e.dir,{recursive:true});size-=e.receipt.bytes;counters.evictions++;
   emit({phase:'evict',hash:e.hash,reason:'capacity',bytes:e.receipt.bytes});
  }
  return size+reserved+bytes<=capacity&&free()-reserved-bytes>=reserve;
 };
 const handle=async(req,res)=>{
  let temp,fd,hash,ownsHash=false,reservation=0;
  try{
   const auth=Buffer.from(req.headers.authorization||''),expected=Buffer.from('Bearer '+token);
   if(req.socket.remoteAddress!=='127.0.0.1'||auth.length!==expected.length||!crypto.timingSafeEqual(auth,expected)){res.writeHead(401).end();return;}
   const match=req.url?.match(/^\/v1\/cache\/([0-9]{1,20})$/);
   if(!match){res.writeHead(404).end();return;}
   hash=match[1];if(!['GET','PUT'].includes(req.method)){res.writeHead(405).end();return;}
   if(active.has(hash)||active.size>=16){res.writeHead(req.method==='GET'?404:409).end();return;}
   active.add(hash);ownsHash=true;
   if(req.method==='GET'){
    let e;try{e=entry(hash);}catch{counters.misses++;emit({phase:'miss',hash});res.writeHead(404).end();return;}
    const opened=regular(path.join(e.dir,'artifact.tar.gz'),maxEntry);fd=opened.fd;
    const digest=crypto.createHash('sha256');
    for await(const chunk of fs.createReadStream(null,{fd,autoClose:false,start:0}))digest.update(chunk);
    if(digest.digest('hex')!==e.receipt.sha256){emit({phase:'reject',hash,reason:'digest-mismatch'});fs.closeSync(fd);fd=undefined;fs.rmSync(e.dir,{recursive:true});res.writeHead(404).end();return;}
    fs.utimesSync(e.dir,new Date(),new Date());counters.hits++;emit({phase:'hit',hash,bytes:e.receipt.bytes});
    res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':e.receipt.bytes});
    await pipeline(fs.createReadStream(null,{fd,autoClose:false,start:0}),res);return;
   }
   try{entry(hash);res.writeHead(409).end();return;}catch{}
   const bytes=Number(req.headers['content-length']);
   if(!Number.isSafeInteger(bytes)||bytes<=0||bytes>maxEntry||!admit(bytes)){res.writeHead(403).end();return;}
   reservation=bytes;reserved+=bytes;
   temp=fs.mkdtempSync(path.join(root,'.incoming-'+job.id+'-'));
   const digest=crypto.createHash('sha256');let received=0;
   const guard=new Transform({transform(chunk,encoding,callback){received+=chunk.length;if(received>bytes)return callback(Error('Cache upload exceeded limit'));digest.update(chunk);callback(null,chunk);}});
   await pipeline(req,guard,fs.createWriteStream(path.join(temp,'artifact.tar.gz'),{flags:'wx',mode:0o600}));
   if(received!==bytes)throw Error('Incomplete cache upload');
   await validateArchive(path.join(temp,'artifact.tar.gz'));
   const receipt={version:1,scope,inputHash:hash,bytes,sha256:digest.digest('hex'),createdAt:Date.now()};
   fs.writeFileSync(path.join(temp,'receipt.json'),JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o600});
   fs.renameSync(temp,path.join(root,hash));temp=undefined;counters.stores++;emit({phase:'store',hash,bytes});res.writeHead(200).end();
  }catch(error){emit({phase:'unavailable',reason:'cache-io'});if(!res.headersSent)res.writeHead(req.method==='GET'?404:403).end();else res.destroy();}
  finally{if(fd!==undefined)fs.closeSync(fd);if(temp)fs.rmSync(temp,{recursive:true,force:true});if(ownsHash)active.delete(hash);reserved-=reservation;}
 };
 const server=http.createServer((req,res)=>{const operation=handle(req,res);inflight.add(operation);void operation.finally(()=>inflight.delete(operation)).catch(()=>res.destroy());});
 server.requestTimeout=120000;server.headersTimeout=10000;server.maxHeadersCount=20;server.maxConnections=32;
 try{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});}
 catch(error){fs.rmSync(local,{recursive:true,force:true});releaseLock();throw error;}
 emit({phase:'ready',retention:'capacity-only',capacityBytes:capacity,reserveBytes:reserve});
 return {env:{NX_DAEMON:'false',NX_CACHE_DIRECTORY:path.join(local,'artifacts'),NX_WORKSPACE_DATA_DIRECTORY:path.join(local,'workspace-data'),NX_SELF_HOSTED_REMOTE_CACHE_SERVER:'http://127.0.0.1:'+server.address().port,NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN:token},async close(){
  if(stopped)return;stopped=true;server.closeIdleConnections();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  await Promise.allSettled([...inflight]);
  try{fs.rmSync(local,{recursive:true,force:true});}finally{releaseLock();emit({phase:'complete',...counters});}
 }};
}
module.exports={startPipelineCache,validateArchive};
