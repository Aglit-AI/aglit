'use strict';
// A development-only, read-only source channel. The signed Host ingests its own
// private files; external compiler processes never need access to its container.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const sourceNames=Object.freeze(['controller/main.cjs','controller/setup-preload.cjs','renderer/setup.js','renderer/setup.css','renderer/index.html']);
const maximum=32*1024**2,uid=process.getuid?.();
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');
const unavailable=()=>Error('Private compiled Host source is unavailable or changed');
function privateDirectory(directory){const s=fs.lstatSync(directory);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==uid||(s.mode&0o777)!==0o700||fs.realpathSync(directory)!==directory)throw unavailable();}
function sourceFile(root,name,limit){
 const file=path.join(root,name);
 for(let directory=path.dirname(file);;directory=path.dirname(directory)){privateDirectory(directory);if(directory===root)break;if(directory===path.dirname(directory))throw unavailable();}
 const before=fs.lstatSync(file,{bigint:true});
 if(!before.isFile()||before.isSymbolicLink()||before.uid!==BigInt(uid)||before.nlink!==1n||(before.mode&0o777n)!==0o600n||before.size<1n||before.size>BigInt(limit)||fs.realpathSync(file)!==file)throw unavailable();
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  if(stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(before))throw unavailable();
  const bytes=Buffer.alloc(Number(before.size)+1);let count=0;
  while(count<bytes.length){const read=fs.readSync(fd,bytes,count,bytes.length-count,count);if(!read)break;count+=read;}
  if(count!==Number(before.size)||stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(before)||stamp(fs.lstatSync(file,{bigint:true}))!==stamp(before)||fs.realpathSync(file)!==file)throw unavailable();
  return{bytes:bytes.subarray(0,count),stamp:stamp(before)};
 }finally{fs.closeSync(fd);}
}
function closed(input,keys){return !!input&&typeof input==='object'&&!Array.isArray(input)&&Object.keys(input).sort().join(',')===keys.slice().sort().join(',');}
async function createHostSourceTransport({output,id,validateHostPid,onStarted,onRestartRequested,onRestartRejected,hostSource=true}){
 if(typeof hostSource!=='boolean'||(hostSource&&(typeof output!=='string'||!path.isAbsolute(output)||path.resolve(output)!==output||typeof uid!=='number'))||typeof id!=='string'||
  !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)||
  [validateHostPid,onStarted,onRestartRequested].some(value=>typeof value!=='function')||onRestartRejected!==undefined&&typeof onRestartRejected!=='function')throw Error('An owned Host source transport session is required');
 if(hostSource)privateDirectory(output);
 const {parseDevelopmentGeneration}=require('../../host-setup-shared/src/contracts/customer-desktop-development.cjs');
 const desktopWaiters=new Map();let desktopSnapshot,desktopRevision=0;
 const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});promise.catch(()=>{});return{promise,resolve,reject}};
 const cancelDesktopGeneration=()=>{for(const w of desktopWaiters.values()){w.staged.reject(Error('Desktop source session closed'));w.ready.reject(Error('Desktop source session closed'));}desktopWaiters.clear();desktopSnapshot=undefined;};
 const pair=crypto.generateKeyPairSync('ed25519'),publicKey=pair.publicKey.export({type:'spki',format:'der'}).toString('base64');
 let stopping=false,closedTransport=false,readyStamp,readyHash,files,cached,invalidated=true;
 const envelope=()=>{
  if(cached&&cached.stop===stopping)return cached;
  const payload=JSON.stringify({kind:'aglit-host-source-snapshot-v1',session:id,stop:stopping,files});
  if(Buffer.byteLength(payload)>maximum)throw unavailable();
  const body=Buffer.from(JSON.stringify({payload,signature:crypto.sign(null,Buffer.from(payload),pair.privateKey).toString('base64')}));
  if(body.length>maximum)throw unavailable();
  cached={stop:stopping,body,etag:'"'+digest(payload)+'"'};return cached;
 };
 const snapshot=()=>{
  if(stopping&&files)return envelope();
  const observation=sourceFile(output,'ready.json',16384);
  if(!invalidated&&files&&readyStamp===observation.stamp)return envelope();
  const nextHash=digest(observation.bytes);
  if(files&&nextHash===readyHash){readyStamp=observation.stamp;invalidated=false;return envelope();}
  const ready=JSON.parse(observation.bytes.toString('utf8'));
  if(!closed(ready,['kind','files'])||ready.kind!=='aglit-host-source-files-v1'||!Array.isArray(ready.files)||ready.files.length!==sourceNames.length)throw unavailable();
  const next=[];let total=0;
  for(let i=0;i<sourceNames.length;i++){
   const row=ready.files[i];
   if(!closed(row,['path','bytes','sha256'])||row.path!==sourceNames[i]||!Number.isSafeInteger(row.bytes)||row.bytes<1||row.bytes>maximum||typeof row.sha256!=='string'||!/^[a-f0-9]{64}$/.test(row.sha256))throw unavailable();
   total+=row.bytes;if(total>maximum)throw unavailable();
   const bytes=sourceFile(output,row.path,maximum).bytes;
   if(bytes.length!==row.bytes||digest(bytes)!==row.sha256)throw unavailable();
   next.push(Object.freeze({path:row.path,bytes:row.bytes,sha256:row.sha256,base64:bytes.toString('base64')}));
  }
  if(!sourceFile(output,'ready.json',16384).bytes.equals(observation.bytes))throw unavailable();
  // Keep the previous complete snapshot if a new snapshot exceeds the envelope
  // bound. A partial rebuild never replaces the last admitted generation.
  const previous={files,readyHash,readyStamp,cached};
  files=Object.freeze(next);readyHash=nextHash;readyStamp=observation.stamp;cached=undefined;
  try{const result=envelope();invalidated=false;return result;}catch(error){({files,readyHash,readyStamp,cached}=previous);throw error;}
 };
 if(hostSource)snapshot();
 const reject=(response,status,message)=>{if(response.destroyed||response.writableEnded)return;response.writeHead(status,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});response.end(message+'\n');};
 const server=http.createServer({maxHeaderSize:8192},async(request,response)=>{
  try{
   if(closedTransport)return reject(response,503,'Host source session has closed');
   const raw=request.rawHeaders.map((_,index)=>index%2===0?request.rawHeaders[index].toLowerCase():undefined).filter(Boolean);
   if(raw.some((name,index)=>raw.indexOf(name)!==index)||Object.hasOwn(request.headers,'origin')||Object.keys(request.headers).some(name=>name.startsWith('access-control-'))||request.headers['x-aglit-host-source-session']!==id)return reject(response,403,'This local Host source session is required');
   if(request.method==='GET'&&request.url==='/cli-bootstrap'){
    if(stopping||Object.hasOwn(request.headers,'transfer-encoding')||Number(request.headers['content-length']||0)!==0)return reject(response,400,'Source reads require the active original session');
    const prepared=require('../../../scripts/deploy/prepare-mini-computer-cli.cjs').prepareHostCliBootstrap(path.resolve(__dirname,'../../..'));
    const bytes=fs.readFileSync(prepared.archive);
    if(bytes.length!==prepared.descriptor.archiveBytes||digest(bytes)!==prepared.descriptor.archiveSha256)throw unavailable();
    const payload=JSON.stringify({kind:'aglit-host-cli-bootstrap-v1',session:id,descriptor:prepared.descriptor,archive:bytes.toString('base64')});
    const body=Buffer.from(JSON.stringify({payload,signature:crypto.sign(null,Buffer.from(payload),pair.privateKey).toString('base64')}));
    if(body.length>96*1024**2)throw unavailable();
    response.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Length':body.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});response.end(body);return;
   }
   if(request.method==='GET'&&request.url==='/desktop-source'){
    if(Object.hasOwn(request.headers,'transfer-encoding')||Number(request.headers['content-length']||0)!==0)return reject(response,400,'Source reads do not accept a request body');
    if(!desktopSnapshot||stopping)return reject(response,404,'No Desktop generation has been published');
    const headers={'Cache-Control':'no-store','ETag':desktopSnapshot.etag,'X-Content-Type-Options':'nosniff'};
    if(request.headers['if-none-match']===desktopSnapshot.etag){response.writeHead(304,headers);response.end();return;}
    response.writeHead(200,{...headers,'Content-Type':'application/json; charset=utf-8','Content-Length':desktopSnapshot.body.length});response.end(desktopSnapshot.body);return;
   }
   if(hostSource&&request.method==='GET'&&request.url==='/source'){
    if(Object.hasOwn(request.headers,'transfer-encoding')||Number(request.headers['content-length']||0)!==0)return reject(response,400,'Source reads do not accept a request body');
    const selected=snapshot();
    const headers={'Cache-Control':'no-store','ETag':selected.etag,'X-Content-Type-Options':'nosniff'};
    if(request.headers['if-none-match']===selected.etag){response.writeHead(304,headers);response.end();return;}
    response.writeHead(200,{...headers,'Content-Type':'application/json; charset=utf-8','Content-Length':selected.body.length});response.end(selected.body);return;
   }
   if(request.method!=='POST'||request.url!=='/status')return reject(response,404,'This source transport route is unavailable');
   if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers['content-type']||'')||request.headers['content-length']!==undefined&&(!/^\d+$/.test(request.headers['content-length'])||Number(request.headers['content-length'])>1024))return reject(response,400,'A bounded Host status message is required');
   const chunks=[];let size=0;
   for await(const chunk of request){size+=chunk.length;if(size>1024)return reject(response,413,'Host status messages must be at most 1024 bytes');chunks.push(chunk);}
   let status;try{status=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{return reject(response,400,'A valid Host status message is required');}
   const desktopStatus=['desktop-source-staged','desktop-source-ready','desktop-source-failed'].includes(status?.kind);
   if(!(desktopStatus?closed(status,['kind','pid','generationSha256'])&&typeof status.generationSha256==='string'&&/^[a-f0-9]{64}$/.test(status.generationSha256):closed(status,['kind','pid'])&&['started','restart-requested','restart-rejected'].includes(status.kind))||!Number.isSafeInteger(status.pid)||status.pid<2||status.pid>2147483647)return reject(response,400,'A closed Host status message is required');
   try{if(await validateHostPid(status.pid)===false)throw Error();}catch{return reject(response,403,'The selected running development Host is required');}
   if(closedTransport)return reject(response,503,'Host source session has closed');
   if(desktopStatus){
    const pending=desktopWaiters.get(status.generationSha256);
    if(!pending||desktopSnapshot?.generationSha256!==status.generationSha256||stopping)return reject(response,409,'The current Desktop source generation is required');
    const staged={entryPath:'packages/desktop-app/dist-dev-electron/host-builds/'+status.generationSha256+'/desktop-app/electron/main.js',generationId:status.generationSha256};
    if(status.kind==='desktop-source-staged')pending.staged.resolve(staged);
    else if(status.kind==='desktop-source-ready'){pending.staged.resolve(staged);pending.ready.resolve(staged);}
    else{pending.staged.reject(Error('Desktop source staging or readiness failed; the existing runtime is preserved'));pending.ready.reject(Error('Desktop source staging or readiness failed; the existing runtime is preserved'));}
   }else if(status.kind==='started')await onStarted(status.pid);
   else if(status.kind==='restart-rejected'){if(stopping||!onRestartRejected)return reject(response,409,'The original pending Host restart is required');await onRestartRejected(status.pid);}
   else if(!stopping)await onRestartRequested(status.pid);
   response.writeHead(204,{'Cache-Control':'no-store'});response.end();
  }catch{return reject(response,503,'A complete compiled Host source snapshot is not available yet');}
 });
 server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=1000;server.maxConnections=16;server.maxRequestsPerSocket=50;
 let watcher;
 try{
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.removeListener('error',reject);resolve()});});
  if(hostSource){watcher=fs.watch(output,(_event,name)=>{if(String(name)==='ready.json')invalidated=true;});watcher.on('error',()=>{invalidated=true;});}
 }catch(error){server.close();throw error;}
 const port=server.address().port;
 let closing;
 return{port,publicKey,
  publishDesktopGeneration(value,{initial=false}={}){
   if(closedTransport||stopping)throw Error('Desktop source session closed');
   const generation=parseDevelopmentGeneration(value),payload=JSON.stringify({kind:'aglit-host-desktop-source-snapshot-v1',session:id,revision:++desktopRevision,initial:initial===true,generation});
   if(Buffer.byteLength(payload)>64*1024**2)throw Error('Bounded Desktop generation transfer required');
   const body=Buffer.from(JSON.stringify({payload,signature:crypto.sign(null,Buffer.from(payload),pair.privateKey).toString('base64')}));
   if(body.length>72*1024**2)throw Error('Bounded Desktop generation envelope required');
   for(const previous of desktopWaiters.values()){previous.staged.reject(Error('Desktop generation publication was replaced'));previous.ready.reject(Error('Desktop generation publication was replaced'));}desktopWaiters.clear();
   const pending={staged:deferred(),ready:deferred()};desktopWaiters.set(generation.generationSha256,pending);
   desktopSnapshot={generationSha256:generation.generationSha256,etag:'"'+digest(payload)+'"',body};return pending.staged.promise;
  },
  waitForDesktopGeneration(generationId){const pending=desktopWaiters.get(generationId);if(!pending)return Promise.reject(Error('The original Desktop source generation is unavailable'));return pending.ready.promise;},
  cancelDesktopGeneration,
  requestStop(){if(closedTransport)return;stopping=true;cached=undefined;cancelDesktopGeneration();},close(){if(closing)return closing;closedTransport=true;cancelDesktopGeneration();watcher?.close();closing=new Promise(resolve=>{server.close(()=>resolve());server.closeAllConnections?.();});return closing;}};
}
module.exports={createHostSourceTransport,sourceNames};
