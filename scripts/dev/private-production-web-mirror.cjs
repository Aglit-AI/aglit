'use strict';
// Publish the existing production website bytes on the two private web roots.
// Native account/API routes remain owned by their original services.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {configuration}=require('./private-web-environment.cjs');
const {spawnSync}=require('node:child_process'),{pathToFileURL}=require('node:url');
const repo=path.resolve(__dirname,'../..'),state=path.join(os.homedir(),'.aglit-ai/pipelines/web-app/private-mirror');
const origin='https://aglit.ai',maximumBytes=128*1024**2,maximumFile=32*1024**2;
const headerNames=['content-security-policy','strict-transport-security','referrer-policy','x-content-type-options','x-frame-options','permissions-policy','cross-origin-resource-policy'];
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.xml':'application/xml','.txt':'text/plain; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.mp4':'video/mp4','.webm':'video/webm','.wasm':'application/wasm'};
const need=(v,message)=>{if(!v)throw Error(message||'Private website mirror unavailable');};
const sameFiles=(a,b)=>JSON.stringify(Object.entries(a).sort(([x],[y])=>x<y?-1:x>y?1:0))===JSON.stringify(Object.entries(b).sort(([x],[y])=>x<y?-1:x>y?1:0));
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const closed=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys.slice().sort().join(',');
function directory(file,create=false){
 if(!fs.existsSync(file)&&create)fs.mkdirSync(file,{recursive:true,mode:0o700});
 const s=fs.lstatSync(file);need(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(file)===file&&s.uid===process.getuid()&&!(s.mode&0o022));return s;
}
function relative(name){return typeof name==='string'&&name.length>0&&name.length<=1024&&!/[\x00-\x1f\x7f\\?#]/.test(name)&&!name.startsWith('/')&&name.split('/').every(p=>p&&p!=='.'&&p!=='..');}
function read(file,limit=maximumFile,privateOnly=false){
 const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&(privateOnly?0o077:0o022))&&s.size>0&&s.size<=limit&&fs.realpathSync(file)===file);
 const stamp=v=>[v.dev,v.ino,v.size,v.mtimeMs,v.ctimeMs,v.mode,v.nlink].join(':');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{need(stamp(fs.fstatSync(fd))===stamp(s));const bytes=fs.readFileSync(fd);need(bytes.length===s.size&&stamp(fs.fstatSync(fd))===stamp(s)&&stamp(fs.lstatSync(file))===stamp(s));return bytes;}finally{fs.closeSync(fd);}
}
function inventory(root){
 directory(root);const files=Object.create(null);let total=0;
 function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
  const file=path.join(dir,e.name);need(!e.isSymbolicLink());
  if(e.isDirectory()){directory(file);walk(file);}else{
   need(e.isFile());const name=path.relative(root,file).split(path.sep).join('/');need(relative(name));
   const b=read(file);total+=b.length;need(total<=maximumBytes&&Object.keys(files).length<4096);
   files[name]={bytes:b.length,sha256:sha(b)};
  }
 }}walk(root);return files;
}
function validateManifest(m){
 need(closed(m,['version','sourceCommit','files','headers'])&&m.version===1&&/^[a-f0-9]{40}$/.test(m.sourceCommit)&&m.files&&typeof m.files==='object'&&!Array.isArray(m.files)&&Object.keys(m.files).length>0&&Object.keys(m.files).length<=4096);
 let total=0;for(const [name,row]of Object.entries(m.files)){need(relative(name)&&closed(row,['bytes','sha256'])&&Number.isSafeInteger(row.bytes)&&row.bytes>0&&row.bytes<=maximumFile&&/^[a-f0-9]{64}$/.test(row.sha256));total+=row.bytes;}
 need(total<=maximumBytes&&m.files['index.html']&&m.files['release.json']);
 need(m.headers&&typeof m.headers==='object'&&!Array.isArray(m.headers)&&Object.keys(m.headers).every(k=>headerNames.includes(k))&&typeof m.headers['content-security-policy']==='string');
 for(const value of Object.values(m.headers))need(typeof value==='string'&&value.length>0&&value.length<=16384&&!/[\r\n\x00]/.test(value));
 return m;
}
function selection(pointer='current.json'){
 if(!fs.existsSync(path.join(state,pointer)))return null;
 directory(state);const current=JSON.parse(read(path.join(state,pointer),8192,true));
 need(closed(current,['version','slot','manifestSha256'])&&current.version===1&&['a','b'].includes(current.slot)&&/^[a-f0-9]{64}$/.test(current.manifestSha256));
 const bytes=read(path.join(state,'manifest-'+current.slot+'.json'),1024**2,true);need(sha(bytes)===current.manifestSha256);
 const manifest=validateManifest(JSON.parse(bytes)),root=path.join(state,'content-'+current.slot);directory(root);
 return {current,manifest,root};
}
function createHandler(){
 return function serveMirror(req,res){
  const host=String(req.headers.host||req.headers[':authority']||'').toLowerCase().replace(/:443$/,'');
  if(!['dev.aglit.ai','staging.aglit.ai','console.dev.aglit.ai','console.staging.aglit.ai'].includes(host)||!['GET','HEAD'].includes(req.method))return false;
  let url,pathname;
  try{url=new URL(req.url,'https://'+host);pathname=decodeURIComponent(url.pathname);}catch{return false;}
  if(pathname.includes('\\')||pathname.includes('\0')||pathname.split('/').some(p=>p==='.'||p==='..'))return false;
  // The Dev website keeps the existing live source listener; Staging is immutable.
  if(host==='dev.aglit.ai'&&(
    pathname==='/'&&!url.searchParams.has('login')&&!url.searchParams.has('settings')||
    /^\/(?:download|security|privacy|terms|blog(?:\/[^.]*)?|mobile\/open|subscription-success|subscription-cancelled)\/?$/.test(pathname)||
    /^\/(?:assets\/|@|src\/|node_modules\/|__vite_hmr_website$)/.test(pathname)))return false;
  const consoleHost=host.startsWith('console.');
  const callbackState=String(url.searchParams.get('state')||'');
  const browserCallback=['/oauth/callback','/auth/apple/callback'].includes(pathname)&&!callbackState.startsWith('aglit-native.')&&(callbackState.length>0||!/(?:^|;\s*)aglit_native_google=/.test(req.headers.cookie||''));
  // Preserve native callbacks and the original account/API boundary.
  const appDocument=(consoleHost&&(pathname==='/'||pathname==='/index.html'))||browserCallback||pathname==='/'&&url.searchParams.get('login')==='1';
  // Account endpoints are path segments. Public files such as the OAuth
  // callback bridge must still come from the verified static manifest.
  if(!appDocument&&/^\/(?:oauth|api|auth|login|account|users|me|companies|session|devices|agents|remote-access|workspace-branding|\.well-known)(?:[/.]|$)/.test(pathname))return false;
  if(pathname==='/'&&url.searchParams.has('settings'))return false;
  const publicPage=pathname==='/'||pathname==='/index.html'||/^\/(?:download|security|privacy|terms|blog(?:\/[^.]*)?|mobile\/open|subscription-success|subscription-cancelled)\/?$/.test(pathname);
  try{
   const selected=selection();if(!selected)return false;
   let name=appDocument?'__console/index.html':pathname.startsWith('/app-assets/')?'__console'+pathname:consoleHost&&pathname==='/release.json'?'__console/release.json':pathname.replace(/^\//,'');
   if(name.startsWith('__console/')&&!Object.hasOwn(selected.manifest.files,name))return false;
   if(!consoleHost&&pathname.startsWith('/__console/'))return false;if(!relative(name)&&pathname!=='/')return false;
   if(!Object.hasOwn(selected.manifest.files,name)){
    const index=name.replace(/\/$/,'')+'/index.html';
    if(Object.hasOwn(selected.manifest.files,index))name=index;else if(publicPage)name='index.html';else return false;
   }
   if(name==='_headers'||name.split('/').some(p=>p.startsWith('.')))return false;
   const row=selected.manifest.files[name],body=read(path.join(selected.root,...name.split('/')));
   need(body.length===row.bytes&&sha(body)===row.sha256);
   const headers={...selected.manifest.headers,'content-type':mime[path.extname(name)]||'application/octet-stream','content-length':body.length,'cache-control':name.endsWith('.html')||name==='release.json'?'no-store':'no-cache',etag:'"'+row.sha256+'"','x-aglit-mirror-revision':selected.manifest.sourceCommit};
   const environment=configuration(host),domain=host.endsWith('.staging.aglit.ai')||host==='staging.aglit.ai'?'staging.aglit.ai':'dev.aglit.ai';
   need(environment.VITE_APP_HOST==='https://console.'+domain,'Exact environment Console origin required');
   if(req.headers['if-none-match']===headers.etag){delete headers['content-length'];res.writeHead(304,headers);res.end();return true;}
   res.writeHead(200,headers);res.end(req.method==='HEAD'?undefined:body);return true;
  }catch{if(publicPage){res.writeHead(503,{'cache-control':'no-store'});res.end('Website mirror unavailable');return true;}return false;}
 };
}
async function publicResponse(name){
 let url=new URL(name,origin+'/');
 for(let at=0;at<4;at++){
  need(url.origin===origin);const response=await fetch(url,{redirect:'manual',credentials:'omit',headers:{'Cache-Control':'no-cache'},signal:AbortSignal.timeout(15000)});
  if([301,302,303,307,308].includes(response.status)){await response.body?.cancel();url=new URL(response.headers.get('location'),url);continue;}
  need(response.status===200&&response.body,'Production website file unavailable');return response;
 }throw Error('Production website redirect limit');
}
async function publicDigest(response,expected){
 const hash=crypto.createHash('sha256');let count=0;
 for await(const chunk of response.body){count+=chunk.length;need(count<=expected.bytes);hash.update(chunk);}
 need(count===expected.bytes&&hash.digest('hex')===expected.sha256,'Retained website differs from production');
}
async function publish(){
 const environmentBuild=process.argv[2]?.endsWith('-environment');
 const activate=['--publish','--publish-environment'].includes(process.argv[2]);
 if(environmentBuild)process.env.AGLIT_WEB_OUTPUT_SLOT='environment-mirror';
 need(process.platform==='darwin'&&process.argv.length===3&&['--prepare','--publish','--prepare-environment','--publish-environment'].includes(process.argv[2]),'Run the original gateway owner with --prepare or --publish');
 directory(path.join(os.homedir(),'.aglit-ai/development/private-dev-access'));
 const web=await import(pathToFileURL(path.join(repo,'packages/web-app/scripts/verify-deploy-build.mjs')).href),target=web.pagesTargets[0];
 const source=target.directory,release=JSON.parse(read(path.join(source,'release.json'),4096));
 const production=await publicResponse('release.json'),identity=await production.json();
 if(!environmentBuild)need(JSON.stringify(identity)===JSON.stringify(release),'Retained website is not the current production revision');
  else {
   need(/^[a-f0-9]{40}$/.test(release.revision),'Immutable environment Web source required');
   identity.revision=release.revision;
   const pushed=spawnSync('git',['ls-remote','origin','refs/heads/dev-swarm','refs/heads/master'],{cwd:repo,encoding:'utf8',timeout:60000});
   const heads=(pushed.stdout||'').split('\n').map(line=>/^([a-f0-9]{40})\s+refs\/heads\/(?:dev-swarm|master)$/.exec(line)?.[1]).filter(Boolean);
   need(pushed.status===0&&heads.some(head=>spawnSync('git',['merge-base','--is-ancestor',identity.revision,head],{cwd:repo,timeout:30000}).status===0),'Pushed environment Web source required');
  }
 need(release.version===1&&release.entry==='website'&&/^[a-f0-9]{40}$/.test(identity.revision));
 if(!environmentBuild)await web.verifyPagesPublication(web.snapshotPagesBuild(target,identity.revision));
 const scan=spawnSync(process.execPath,[path.join(repo,'scripts/deploy/security-scan-web.js'),'--dirs',source],{cwd:repo,stdio:'inherit',timeout:120000});need(scan.status===0&&!scan.error,'Website security inspection failed');
 const files=inventory(source),pending=environmentBuild?[]:Object.keys(files).filter(n=>n!=='_headers');
 const appSource=environmentBuild?path.join(path.dirname(source),'dist-app'):null;
 if(appSource){const appRelease=JSON.parse(read(path.join(appSource,'release.json'),4096));need(appRelease.revision===identity.revision&&appRelease.entry==='app','Matching Console source required');const appScan=spawnSync(process.execPath,[path.join(repo,'scripts/deploy/security-scan-web.js'),'--dirs',appSource],{cwd:repo,stdio:'inherit',timeout:120000});need(appScan.status===0&&!appScan.error,'Console security inspection failed');for(const [name,row]of Object.entries(inventory(appSource)))files['__console/'+name]=row;}
 const common={};
 if(environmentBuild){const response=await publicResponse('');for(const key of headerNames){const value=response.headers.get(key);if(value)common[key]=value;}await response.body?.cancel();}
 await Promise.all(Array.from({length:4},async()=>{
  for(;;){const name=pending.pop();if(name===undefined)return;
   const response=await publicResponse(name==='index.html'?'':name);
   if(name==='index.html')for(const key of headerNames){const value=response.headers.get(key);if(value)common[key]=value;}
   await publicDigest(response,files[name]);
  }
 }));
 const manifest=validateManifest({version:1,sourceCommit:identity.revision,files,headers:common});
 directory(state,true);const lock=path.join(state,'publication.lock');fs.mkdirSync(lock,{mode:0o700});
 try{
  const previous=selection(),prepared=selection('prepared.json');
  if(prepared){
   need(JSON.stringify(prepared.manifest)===JSON.stringify(manifest)&&sameFiles(inventory(prepared.root),manifest.files),'Prepared website differs from production');
   if(activate)fs.renameSync(path.join(state,'prepared.json'),path.join(state,'current.json'));
   console.log(JSON.stringify({kind:'aglit-private-production-web-mirror-v1',sourceCommit:identity.revision,files:Object.keys(files).length,productionBytesVerified:!environmentBuild,securityInspection:'passed',published:activate,prepared:!activate,reused:true}));return;
  }
  if(previous&&JSON.stringify(previous.manifest)===JSON.stringify(manifest)){console.log(JSON.stringify({kind:'aglit-private-production-web-mirror-v1',sourceCommit:identity.revision,files:Object.keys(files).length,productionBytesVerified:!environmentBuild,securityInspection:'passed',reused:true}));return;}
  const slot=previous?.current.slot==='a'?'b':'a',destination=path.join(state,'content-'+slot),temporary=destination+'.preparing';
  const resume=fs.existsSync(temporary);if(resume)need(sameFiles(inventory(temporary),files),'Prior mirror preparation remains protected');
  const inactiveManifest=path.join(state,'manifest-'+slot+'.json');
  if(fs.existsSync(destination)||fs.existsSync(inactiveManifest)){
   need(previous&&previous.current.slot!==slot,'Active website snapshot remains protected');
   const archivedManifest=validateManifest(JSON.parse(read(inactiveManifest,1024**2,true)));
   need(sameFiles(inventory(destination),archivedManifest.files),'Inactive website snapshot changed');
   const archive=path.join(state,'archive');directory(archive,true);
   const retained=path.join(archive,archivedManifest.sourceCommit+'-'+crypto.randomBytes(8).toString('hex'));fs.mkdirSync(retained,{mode:0o700});
   fs.renameSync(destination,path.join(retained,'content'));fs.renameSync(inactiveManifest,path.join(retained,'manifest.json'));
  }
  if(!resume)fs.mkdirSync(temporary,{mode:0o700});
  for(const [name,row]of Object.entries(files)){
   if(resume)continue;
   const bytes=read(name.startsWith('__console/')&&appSource?path.join(appSource,...name.slice(10).split('/')):path.join(source,...name.split('/')));need(bytes.length===row.bytes&&sha(bytes)===row.sha256);
   const out=path.join(temporary,...name.split('/'));fs.mkdirSync(path.dirname(out),{recursive:true,mode:0o700});fs.writeFileSync(out,bytes,{flag:'wx',mode:0o600});
  }
  const reread=inventory(source);if(appSource)for(const [name,row]of Object.entries(inventory(appSource)))reread['__console/'+name]=row;
  need(sameFiles(reread,files)&&sameFiles(inventory(temporary),files),'Website changed during publication');
  fs.renameSync(temporary,destination);const bytes=Buffer.from(JSON.stringify(manifest)+'\n');
  fs.writeFileSync(path.join(state,'manifest-'+slot+'.json'),bytes,{flag:'wx',mode:0o600});
  const pointer=path.join(state,'current.next.json');fs.writeFileSync(pointer,JSON.stringify({version:1,slot,manifestSha256:sha(bytes)})+'\n',{flag:'wx',mode:0o600});fs.renameSync(pointer,path.join(state,activate?'current.json':'prepared.json'));
  console.log(JSON.stringify({kind:'aglit-private-production-web-mirror-v1',sourceCommit:identity.revision,files:Object.keys(files).length,bytes:Object.values(files).reduce((n,f)=>n+f.bytes,0),productionBytesVerified:!environmentBuild,securityInspection:'passed',published:activate,prepared:!activate,origins:['https://dev.aglit.ai','https://staging.aglit.ai']}));
 }finally{fs.rmdirSync(lock);}
}
module.exports={createHandler,publish};
if(require.main===module)publish().catch(error=>{console.error(error.message);process.exitCode=1;});
