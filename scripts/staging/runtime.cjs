#!/usr/bin/env node
'use strict';
// Device-local compiled artifacts only: no source watcher, cloud account or deploy path.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),http=require('node:http');
const net=require('node:net');
const {spawn,execFileSync}=require('node:child_process');
const ORIGIN='https://staging.aglit.ai';
function privateJson(file){
 const s=fs.lstatSync(file);
 if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o077))throw Error('Owner-only staging configuration required: '+path.basename(file));
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
function digest(file){return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
function manifestAt(directory){
 const manifest=JSON.parse(fs.readFileSync(path.join(directory,'manifest.json'),'utf8'));
 if(manifest.version!==2||manifest.engine!=='@aglit-ai/server'||manifest.qualificationOnly!==true||manifest.licenseMode!=='unlicensed-local-login-ledger'||JSON.stringify(manifest.services)!==JSON.stringify(['public-api','notification-capabilities'])||manifest.origin!==ORIGIN||!/^([a-f0-9]{40})$/.test(manifest.sourceSha)||!manifest.files||typeof manifest.files!=='object')throw Error('Source-bound staging manifest required');
 // Existing manifests keep their original source ref after the branch rename.
 if(manifest.sourceMode!==undefined&&(manifest.sourceMode==='integrated-master'?manifest.sourceRef!=='refs/heads/master':manifest.sourceMode!=='qualification-ref'||!(['refs/heads/dev-swarm','refs/heads/dev'].includes(manifest.sourceRef)||/^refs\/heads\/review\/[a-z0-9][a-z0-9._-]*$/.test(manifest.sourceRef||''))))throw Error('Invalid staging source admission');
 for(const [name,hash]of Object.entries(manifest.files)){
  if(name.startsWith('/')||name.split('/').some(s=>!s||s==='.'||s==='..')||!/^[a-f0-9]{64}$/.test(hash))throw Error('Invalid staging artifact path or hash');
  const file=path.join(directory,name),s=fs.lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||fs.realpathSync(file)!==file||digest(file)!==hash)throw Error('Staging artifact integrity failed: '+name);
 }
 const actual=[];
 function inventory(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){
  const file=path.join(dir,e.name);if(e.isDirectory()&&!e.isSymbolicLink())inventory(file);
  else if(e.isFile()&&!e.isSymbolicLink())actual.push(path.relative(directory,file).split(path.sep).join('/'));
  else throw Error('Staging artifact contains a link or special file');
 }}
 inventory(directory);
 if(actual.filter(n=>n!=='manifest.json').sort().join('\n')!==Object.keys(manifest.files).sort().join('\n'))throw Error('Staging artifact has untracked files');
 return manifest;
}
function freePort(port){return new Promise((resolve,reject)=>{const probe=net.createServer();probe.once('error',reject);probe.listen(port,'127.0.0.1',()=>probe.close(resolve));});}
function readyPort(port,child){return new Promise((resolve,reject)=>{
 const deadline=Date.now()+45000;
 function check(){
  if(child.exitCode!==null||child.signalCode)return reject(Error('Staging server exited before readiness'));
  const socket=net.connect({host:'127.0.0.1',port});
  socket.once('connect',()=>{socket.destroy();resolve();});
  socket.once('error',()=>{socket.destroy();if(Date.now()>=deadline)reject(Error('Staging server readiness timed out'));else setTimeout(check,250);});
  socket.setTimeout(1000,()=>socket.destroy(Error('Readiness timeout')));
 }check();
});}

// Only manifest-admitted, content-hashed JS/CSS receive immutable caching or gzip.
const {createAssetResponder,resolveStaticFile:resolveSharedStaticFile,proxyRequest}=require(fs.existsSync(path.join(__dirname,'http-front.cjs'))?'./http-front.cjs':'../../packages/server/src/http-front.cjs');



function createRetainedAssetResponder(state,slot,mime){
 const previousSlot=slot==='a'?'b':'a';
 const directory=path.join(state,'releases',previousSlot);
 const installation=path.join(state,'server-install-'+previousSlot);
 let artifact;
 try{
  const receipt=privateJson(path.join(installation,'installation.json'));
  if(receipt.version!==1||receipt.qualificationOnly!==true||fs.realpathSync(directory)!==directory)return null;
  const manifestFile=path.join(directory,'manifest.json');
  if(fs.realpathSync(manifestFile)!==manifestFile)return null;
  const manifest=fs.readFileSync(manifestFile);
  if(crypto.createHash('sha256').update(manifest).digest('hex')!==receipt.artifactSha256)return null;
  artifact=JSON.parse(manifest);
  if(artifact.sourceSha!==receipt.sourceSha||!artifact.files)return null;
 }catch{return null;}
 const sendAsset=createAssetResponder(directory,artifact,mime);
 return async function sendRetained(req,res,pathname){
  if(!['GET','HEAD'].includes(req.method)||!/^\/remote-access\/assets\/[A-Za-z0-9_-]{8}\.(?:js|css)$/.test(pathname))return false;
  const file=pathname.replace(/^\/remote-access\//,'assets/');
  const hash=artifact.files[file];
  if(!hash)return false;
  const absolute=path.join(directory,file);
  let bytes;
  try{
   const stat=await fs.promises.lstat(absolute);
   if(!stat.isFile()||stat.size>8*1024*1024||await fs.promises.realpath(absolute)!==absolute)return false;
   bytes=await fs.promises.readFile(absolute);
  }catch{return false;} // The next installation can replace the retired slot.
  if(bytes.length>8*1024*1024||crypto.createHash('sha256').update(bytes).digest('hex')!==hash)return false;
  await sendAsset(req,res,file,bytes);
  return true;
 };
}

function resolveStaticFile(artifact,pathname,req){return resolveSharedStaticFile(artifact,pathname,req,ORIGIN);}
function proxyStagingRequest(req,res,headers,port=58988){return proxyRequest(req,res,headers,port);}

async function start(directory,state=path.join(os.homedir(),'.aglit-ai/staging')){
 if(process.platform!=='darwin')throw Error('Initial staging host requires its original macOS launchd session');
 directory=fs.realpathSync(directory);state=path.resolve(state);
 const s=fs.lstatSync(state);
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||fs.realpathSync(state)!==state)throw Error('Owner-only staging state required');
 const host=privateJson(path.join(state,'host.json'));
 const uuid=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8',timeout:10000}).match(/"IOPlatformUUID"\s*=\s*"([A-F0-9-]+)"/)?.[1];
 if(host.version!==1||host.hardwareUuid!==uuid||host.port!==58987)throw Error('Original staging host and front loopback port required');
 const artifact=manifestAt(directory),artifactSha256=digest(path.join(directory,'manifest.json'));
 const slot=path.basename(directory);
 if(!['a','b'].includes(slot)||path.dirname(directory)!==path.join(state,'releases'))throw Error('Fixed original staging release slot required');
 const install=path.join(state,'server-install-'+slot);
 const installStat=fs.lstatSync(install);
 if(!installStat.isDirectory()||installStat.isSymbolicLink()||installStat.uid!==process.getuid()||installStat.mode&0o077||fs.realpathSync(install)!==install)throw Error('Canonical owner-only installed server directory required');
 const receipt=privateJson(path.join(install,'installation.json'));
 if(receipt.version!==1||receipt.sourceSha!==artifact.sourceSha||receipt.artifactSha256!==artifactSha256||receipt.packageSha256!==digest(path.join(directory,'server.tgz'))||receipt.qualificationOnly!==true)throw Error('Audited installed qualification package receipt required');
 const packageRoot=path.join(install,'node_modules/@aglit-ai/server');
 if(fs.realpathSync(packageRoot)!==packageRoot)throw Error('Original installed server package required');
 if(!receipt.packageFiles||typeof receipt.packageFiles!=='object'||Array.isArray(receipt.packageFiles)||!Object.keys(receipt.packageFiles).length||!/^[a-f0-9]{64}$/.test(receipt.lockSha256||''))throw Error('Audited installed package inventory required');
 const lockFile=path.join(install,'package-lock.json'),lockStat=fs.lstatSync(lockFile);
 if(!lockStat.isFile()||lockStat.isSymbolicLink()||fs.realpathSync(lockFile)!==lockFile||digest(lockFile)!==receipt.lockSha256)throw Error('Installed dependency lock differs from receipt');
 for(const [name,hash]of Object.entries(receipt.packageFiles)){
  if(name.startsWith('/')||name.includes('\\')||name.split('/').some(part=>!part||part==='.'||part==='..')||!/^[a-f0-9]{64}$/.test(hash))throw Error('Invalid installed package inventory');
  const file=path.join(packageRoot,name),stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||fs.realpathSync(file)!==file||digest(file)!==hash)throw Error('Installed server package differs from audited archive');
 }
 for(const required of ['package.json','dist/cli.cjs','dist/runtime.cjs','dist/worker.js','dist/bindings.json'])if(!receipt.packageFiles[required])throw Error('Installed server inventory incomplete');
 const pkg=JSON.parse(fs.readFileSync(path.join(packageRoot,'package.json'),'utf8'));
 if(pkg.name!=='@aglit-ai/server'||pkg.bin?.['aglit-server']!=='dist/cli.cjs')throw Error('Installed enterprise server CLI required');
 const cli=path.join(packageRoot,'dist/cli.cjs');
 const cliStat=fs.lstatSync(cli);
 if(!cliStat.isFile()||cliStat.isSymbolicLink()||fs.realpathSync(cli)!==cli)throw Error('Original regular server CLI required');
 const configFile=path.join(state,'serverconfig.json'),config=privateJson(configFile);
 if(config.publicOrigin!==ORIGIN||config.port!==58988||config.loginReporting!==undefined)throw Error('Private staging server origin/port and local-only unlicensed reporting required');
 const authFile=path.join(state,'auth.env'),authStat=fs.lstatSync(authFile);
 if(!authStat.isFile()||authStat.isSymbolicLink()||authStat.nlink!==1||authStat.uid!==process.getuid()||authStat.mode&0o077||fs.realpathSync(authFile)!==authFile)throw Error('Private installed server secrets required');
 await freePort(58988); // Refuse adoption of an unrelated existing listener.
 const child=spawn(process.execPath,[cli,'start','--api-only','--config',configFile,'--state-dir',path.join(state,'server'),'--secrets-file',authFile],{
  cwd:install,env:{PATH:'/opt/homebrew/bin:/usr/bin:/bin',LANG:'en_US.UTF-8',TZ:'UTC',NO_COLOR:'1',
    AGLIT_DEVICE_TRANSPORT_PROVIDER:process.env.AGLIT_DEVICE_TRANSPORT_PROVIDER??'tailscale',
    ...(process.env.AGLIT_TAILSCALE_DOMAIN ? {AGLIT_TAILSCALE_DOMAIN:process.env.AGLIT_TAILSCALE_DOMAIN} : {})},stdio:['ignore','inherit','inherit'],windowsHide:true,
 });
 let stopping=false,server;
 const connections=new Set();
 function stop(){if(stopping)return;stopping=true;server?.close();for(const socket of connections)socket.destroy();child.kill('SIGTERM');}
 child.once('error',()=>{stop();});
 child.once('exit',()=>{if(!stopping){stop();process.exitCode=1;}});
 try{await readyPort(58988,child);}catch(error){stop();throw error;}
 const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.wasm':'application/wasm','.mp4':'video/mp4','.webm':'video/webm','.txt':'text/plain; charset=utf-8'};
 function requestPath(req){
  if(typeof req.url!=='string'||!req.url.startsWith('/')||req.url.startsWith('//'))throw Error('Invalid staging request target');
  const raw=decodeURIComponent(req.url.split('?')[0]);
  if(raw.includes('\\')||raw.includes('\0')||raw.split('/').some(p=>p==='.'||p==='..'))throw Error('Invalid staging path');
  if(!['staging.aglit.ai','staging.aglit.ai:443','127.0.0.1:58987'].includes(String(req.headers.host||'').toLowerCase()))throw Error('Staging request host differs');
  return new URL(req.url,ORIGIN).pathname;
 }
 function proxyHeaders(req){
  const headers={...req.headers,host:'staging.aglit.ai','x-forwarded-host':'staging.aglit.ai','x-forwarded-proto':'https'};
  delete headers.forwarded;delete headers['x-forwarded-port'];return headers;
 }
 const sendAsset=createAssetResponder(directory,artifact,mime);
 const sendRetained=createRetainedAssetResponder(state,slot,mime);
 server=http.createServer(async(req,res)=>{
  try{
   const pathname=requestPath(req);
   if(pathname==='/__aglit_staging_revision'&&['GET','HEAD'].includes(req.method)){
    res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});res.end(req.method==='HEAD'?undefined:JSON.stringify({version:2,origin:ORIGIN,sourceSha:artifact.sourceSha,sourceMode:artifact.sourceMode||'integrated-master',sourceRef:artifact.sourceRef||'refs/heads/master',artifactSha256,engine:artifact.engine,qualificationOnly:true,licenseMode:artifact.licenseMode,services:artifact.services}));return;
   }
   const file=resolveStaticFile(artifact,pathname,req);
   if(file){await sendAsset(req,res,file);return;}
   if(sendRetained&&await sendRetained(req,res,pathname))return;
   proxyStagingRequest(req,res,proxyHeaders(req));
  }catch{res.writeHead(400,{'cache-control':'no-store'});res.end('Invalid staging request');}
 });
 server.on('connection',socket=>{connections.add(socket);socket.once('close',()=>connections.delete(socket));});
 server.on('upgrade',(req,socket,head)=>{
  socket.on('error',()=>socket.destroy());
  try{
   requestPath(req);
   const upstream=http.request({host:'127.0.0.1',port:58988,path:req.url,method:'GET',headers:proxyHeaders(req)});
   upstream.once('upgrade',(response,remote,remoteHead)=>{
    remote.on('error',()=>socket.destroy());
    socket.once('close',()=>remote.destroy());
    if(socket.destroyed){remote.destroy();return;}
    const lines=[`HTTP/1.1 ${response.statusCode} ${response.statusMessage}`];
    for(let i=0;i<response.rawHeaders.length;i+=2)lines.push(response.rawHeaders[i]+': '+response.rawHeaders[i+1]);
    socket.write(lines.join('\r\n')+'\r\n\r\n');if(remoteHead.length)socket.write(remoteHead);if(head.length)remote.write(head);
    remote.pipe(socket);socket.pipe(remote);
   });
   upstream.once('response',response=>{response.on('error',()=>socket.destroy());response.resume();socket.end(`HTTP/1.1 ${response.statusCode||502} Rejected\r\nConnection: close\r\n\r\n`);});
   upstream.once('error',()=>socket.destroy());socket.once('close',()=>upstream.destroy());upstream.end();
  }catch{socket.destroy();}
 });
 try{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(58987,'127.0.0.1',resolve);});}catch(error){stop();throw error;}
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,stop);
 console.log('Staging qualification renderer and installed enterprise server ready: '+artifact.sourceSha);
 return {server,child,stop};
}
module.exports={start,manifestAt,privateJson,digest,createAssetResponder,createRetainedAssetResponder,resolveStaticFile,proxyStagingRequest,ORIGIN};
if(require.main===module)start(process.argv[2]||path.join(os.homedir(),'.aglit-ai/staging/current')).catch(error=>{console.error(error.message);process.exitCode=1;});
