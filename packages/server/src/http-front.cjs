'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http');
const {matchRemoteBrowserRoute}=require('./console-routes.generated.cjs');
function createAssetResponder(directory,artifact,mime){
 const zlib=require('node:zlib'),{promisify}=require('node:util'),gzip=promisify(zlib.gzip);
 const cached=new Map(),pending=new Map();let cacheBytes=0;
 const maxSource=8*1024*1024,maxCache=16*1024*1024,maxEntries=64,maxConcurrent=2;
 function qualities(header){
  const values=new Map();
  for(const item of String(header||'').slice(0,2048).split(',')){
   const [token,...parameters]=item.trim().toLowerCase().split(';'),name=token.trim();if(!name)continue;
   const q=parameters.find(p=>p.trim().startsWith('q='));
   const value=q?Number(q.trim().slice(2)):1;
   values.set(name,Number.isFinite(value)&&value>=0&&value<=1?value:0);
  }
  return {gzip:values.get('gzip')??values.get('*')??0,identity:values.get('identity')??(values.get('*')===0?0:1)};
 }
 async function compressed(file,absolute,stat){
  const hash=artifact.files[file],key=file+':'+hash;
  if(cached.has(key))return cached.get(key);
  if(pending.has(key))return pending.get(key);
  // Never queue unbounded compression work on the API host. Other requests can
  // use the unchanged identity representation while both slots are occupied.
  if(pending.size>=maxConcurrent||stat.size>maxSource)return null;
  const work=(async()=>{
   const bytes=await fs.promises.readFile(absolute);
   if(bytes.length!==stat.size||crypto.createHash('sha256').update(bytes).digest('hex')!==hash)throw Error('Server asset differs from manifest');
   const body=await gzip(bytes,{level:6});
   if(body.length>=bytes.length)return null;
   while(cached.size&&(cacheBytes+body.length>maxCache||cached.size>=maxEntries)){
    const oldest=cached.keys().next().value;cacheBytes-=cached.get(oldest).length;cached.delete(oldest);
   }
   cached.set(key,body);cacheBytes+=body.length;return body;
  })();
  pending.set(key,work);try{return await work;}finally{pending.delete(key);}
 }
 return async function sendAsset(req,res,file,verifiedBytes){
  const hash=artifact.files[file];
  if(!hash){res.writeHead(503,{'cache-control':'no-store'});res.end('Server renderer unavailable');return;}
  const absolute=path.join(directory,file),size=verifiedBytes?.length??fs.statSync(absolute).size,html=file.endsWith('.html');
  const immutable=/^(?:assets\/assets\/|website\/assets\/[^/]+-)[A-Za-z0-9_-]{8}\.(?:js|css)$/.test(file);
  const quality=qualities(req.headers['accept-encoding']);
  const body=!verifiedBytes&&immutable&&!req.headers.range&&quality.gzip>0&&quality.gzip>=quality.identity?await compressed(file,absolute,{size}):null;
  if(!body&&quality.identity===0){res.writeHead(406,{'cache-control':'no-store',...(immutable?{'vary':'Accept-Encoding'}:{})});res.end();return;}
  const etag='"'+(body?crypto.createHash('sha256').update(body).digest('hex'):hash)+'"';
  const headers={'content-type':mime[path.extname(file)]||'application/octet-stream','content-length':body?body.length:size,'x-content-type-options':'nosniff','cache-control':immutable?'public, max-age=31536000, immutable':html?'no-store':'no-cache','etag':etag,...(immutable?{'vary':'Accept-Encoding'}:{}),...(body?{'content-encoding':'gzip'}:{}),...(html?documentSecurityHeaders:{})};
  const matches=String(req.headers['if-none-match']||'').split(',').map(value=>value.trim().replace(/^W\//,'')).some(value=>value==='*'||value===etag);
  if(immutable&&matches){delete headers['content-length'];res.writeHead(304,headers);res.end();return;}
  res.writeHead(200,headers);
  if(req.method==='HEAD')res.end();else if(body||verifiedBytes)res.end(body??verifiedBytes);else fs.createReadStream(absolute).once('error',()=>res.destroy()).pipe(res);
 };
}
// Same values the hosted Worker sends (public-api http-security.ts). The policy carries only
// frame-ancestors: the Worker's full policy needs a per-response script nonce in the page.
const documentSecurityHeaders={'strict-transport-security':'max-age=31536000; includeSubDomains','content-security-policy':"frame-ancestors 'none'",'x-frame-options':'DENY','referrer-policy':'strict-origin-when-cross-origin'};
function resolveStaticFile(artifact,pathname,req,origin='http://localhost'){
 if(!['GET','HEAD'].includes(req.method))return null;
 const relative=pathname.startsWith('/remote-access/')?pathname.slice('/remote-access/'.length):pathname.slice(1);
 const file='assets/'+relative;
 const params=new URL(req.url,origin).searchParams;
 const nativeClient=req.headers['x-aglit-mobile-client']==='1'||params.get('client')==='mobile'||/Aglit-Mobile/i.test(String(req.headers['user-agent']||''));
 // Account-provider routes own browser navigations and set the OAuth transaction cookie.
 if(pathname==='/auth/providers'||/^\/auth\/providers\/[a-z][a-z0-9-]{0,47}\/(?:start|callback)$/.test(pathname))return null;
 if(pathname==='/oauth/callback'){
  const state=params.get('state');
  if(state?.startsWith('aglit-native.')||String(req.headers.cookie||'').includes('aglit_native_google='))return null;
 }
 if(['/','/index.html','/oauth/callback','/auth/apple/callback'].includes(pathname)&&!nativeClient&&artifact.files['website/index.html'])return 'website/index.html';
 // Public website SPA routes must resolve before the authenticated API proxy.
 if((pathname==='/docs'||pathname==='/docs/')&&artifact.files['website/index.html'])return 'website/index.html';
 const websiteFile='website/'+pathname.slice(1);
 if(!pathname.startsWith('/remote-access/')&&artifact.files[websiteFile]&&websiteFile!=='website/index.html')return websiteFile;
 if(artifact.files[file]&&file!=='assets/index.html')return file;
 // Website browser navigation belongs to its SPA, including unknown routes.
 // Explicit Console navigation is prefixed by the ingress.
 const destination=req.headers['sec-fetch-dest'],accept=String(req.headers.accept||'');
 const accountPage=/^\/(?:chats|tasks|pipelines|settings|agents|setup)(?:\/[^.]*)?\/?$/;
 const websiteNavigation=!nativeClient&&!req.headers.upgrade&&!pathname.startsWith('/remote-access')&&
  (!destination||['document','iframe'].includes(destination))&&
  (!accept||/text\/html|application\/xhtml\+xml|\*\/\*/i.test(accept))&&
  (['document','iframe'].includes(destination)||/text\/html|application\/xhtml\+xml/i.test(accept)||
   matchRemoteBrowserRoute(pathname)||accountPage.test(pathname)||pathname==='/login');
 if(websiteNavigation&&artifact.files['website/index.html'])return 'website/index.html';
 if(pathname.startsWith('/remote-access/')&&(matchRemoteBrowserRoute('/'+relative)||accountPage.test('/'+relative)||relative==='login'||relative==='account/server'))return 'assets/index.html';
 if(pathname==='/'||pathname==='/index.html'||pathname==='/oauth/callback'||pathname==='/login'||pathname==='/account/server'||pathname==='/remote-access'||pathname==='/remote-access/'||matchRemoteBrowserRoute(pathname)||/^\/(?:chats|tasks|pipelines|settings|agents|setup)(?:\/[^.]*)?\/?$/.test(pathname))return 'assets/index.html';
 return null;
}

function httpHopHeaders(headers){
 // Each connection negotiates its own lifetime and message framing.
 const forwarded={...headers};
 const nominated=String(headers.connection||'').toLowerCase().split(',').map(name=>name.trim());
 for(const name of ['connection','keep-alive','proxy-connection','proxy-authenticate','proxy-authorization','te','trailer','transfer-encoding','upgrade',...nominated])delete forwarded[name];
 return forwarded;
}

function proxyRequest(req,res,headers,port){
 const fail=()=>{
  if(res.destroyed||res.writableEnded)return;
  if(res.headersSent){res.destroy();return;}
  res.writeHead(502,{'cache-control':'no-store'});res.end('Server service unavailable');
 };
 const upstream=http.request({host:'127.0.0.1',port,path:req.url,method:req.method,headers:httpHopHeaders(headers)},response=>{
  response.on('error',fail);
  res.writeHead(response.statusCode||502,httpHopHeaders(response.headers));response.pipe(res);
 });
 upstream.on('error',fail);
 req.on('error',()=>upstream.destroy());
 req.once('aborted',()=>upstream.destroy());
 res.once('close',()=>{if(!res.writableFinished)upstream.destroy();});
 req.pipe(upstream);
}

const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.wasm':'application/wasm','.mp4':'video/mp4','.webm':'video/webm','.txt':'text/plain; charset=utf-8'};
function uiManifest(directory){
 const artifact=JSON.parse(fs.readFileSync(path.join(directory,'ui-manifest.json'),'utf8'));
 if(artifact.version!==1||!artifact.files||!artifact.files['assets/index.html'])throw Error('server_ui_missing');
 for(const [file,hash] of Object.entries(artifact.files)){
  if(!/^assets\/[A-Za-z0-9_./@+-]+$/.test(file)||file.split('/').some(p=>!p||p==='.'||p==='..')||!/^[a-f0-9]{64}$/.test(hash))throw Error('server_ui_invalid');
  const full=path.join(directory,file),s=fs.lstatSync(full);
  if(!s.isFile()||s.isSymbolicLink()||fs.realpathSync(full)!==full||crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')!==hash)throw Error('server_ui_invalid');
 }
 return artifact;
}
async function createHttpFront({directory,artifact=uiManifest(directory),origin,port,upstreamPort}){
 const publicUrl=new URL(origin),connections=new Set(),upstreams=new Set();
 const allowedHosts=new Set([publicUrl.host.toLowerCase(),'127.0.0.1:'+port,'localhost:'+port]);
 function requestPath(req){
  if(typeof req.url!=='string'||!req.url.startsWith('/')||req.url.startsWith('//'))throw Error('Invalid request target');
  const raw=decodeURIComponent(req.url.split('?')[0]);
  if(raw.includes('\\')||raw.includes('\0')||raw.split('/').some(p=>p==='.'||p==='..')||!allowedHosts.has(String(req.headers.host||'').toLowerCase()))throw Error('Invalid request');
  return new URL(req.url,origin).pathname;
 }
 function headers(req){
  const result={...req.headers,host:publicUrl.host,'x-forwarded-host':publicUrl.host,'x-forwarded-proto':publicUrl.protocol.slice(0,-1)};
  delete result.forwarded;delete result['x-forwarded-port'];return result;
 }
 const send=createAssetResponder(directory,artifact,mime);
 // Phone JavaScript updates (packages/mobile-app/scripts/export-web-update.cjs). expo-updates
 // requires its protocol header and absolute asset URLs; answer with this website's origin.
 async function sendMobileUpdateManifest(req,res,file){
  const bytes=await fs.promises.readFile(path.join(directory,file));
  if(crypto.createHash('sha256').update(bytes).digest('hex')!==artifact.files[file])throw Error('Server asset differs from manifest');
  const manifest=JSON.parse(bytes.toString('utf8'));
  for(const asset of [manifest.launchAsset,...(manifest.assets||[])])asset.url=new URL(asset.url,publicUrl.origin).href;
  const body=Buffer.from(JSON.stringify(manifest));
  res.writeHead(200,{'content-type':'application/json; charset=utf-8','content-length':body.length,'cache-control':'no-cache','expo-protocol-version':'0','expo-sfv-version':'0','x-content-type-options':'nosniff'});
  res.end(req.method==='HEAD'?undefined:body);
 }
 const server=http.createServer(async(req,res)=>{
  try{
   const pathname=requestPath(req),file=resolveStaticFile(artifact,pathname,req,origin);
   if(file&&/^\/mobile-updates\/(?:ios|android)\/manifest\.json$/.test(pathname)){await sendMobileUpdateManifest(req,res,file);return;}
   if(file){await send(req,res,file);return;}
   proxyRequest(req,res,headers(req),upstreamPort);
  }catch{if(res.headersSent)res.destroy();else res.writeHead(400,{'cache-control':'no-store'}).end('Invalid server request');}
 });
 server.on('connection',socket=>{connections.add(socket);socket.once('close',()=>connections.delete(socket));});
 server.on('upgrade',(req,socket,head)=>{
  socket.on('error',()=>socket.destroy());
  try{
   requestPath(req);
   const upstream=http.request({host:'127.0.0.1',port:upstreamPort,path:req.url,method:'GET',headers:headers(req)});
   upstreams.add(upstream);upstream.once('close',()=>upstreams.delete(upstream));
   upstream.once('upgrade',(response,remote,remoteHead)=>{
    connections.add(remote);remote.once('close',()=>connections.delete(remote));
    remote.on('error',()=>socket.destroy());remote.once('close',()=>socket.destroy());
    socket.once('close',()=>remote.destroy());
    if(socket.destroyed){remote.destroy();return;}
    const lines=['HTTP/1.1 '+response.statusCode+' '+response.statusMessage];
    for(let i=0;i<response.rawHeaders.length;i+=2)lines.push(response.rawHeaders[i]+': '+response.rawHeaders[i+1]);
    socket.write(lines.join('\r\n')+'\r\n\r\n');if(remoteHead.length)socket.write(remoteHead);if(head.length)remote.write(head);
    remote.pipe(socket);socket.pipe(remote);
   });
   upstream.once('response',response=>{response.on('error',()=>socket.destroy());response.resume();socket.end('HTTP/1.1 '+(response.statusCode||502)+' Rejected\r\nConnection: close\r\n\r\n');});
   upstream.once('error',()=>socket.destroy());socket.once('close',()=>upstream.destroy());upstream.end();
  }catch{socket.destroy();}
 });
 try{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});}catch(error){server.close();throw error;}
 allowedHosts.add('127.0.0.1:'+server.address().port);allowedHosts.add('localhost:'+server.address().port);
 let stopping;
 return {server,stop(){return stopping??=new Promise(resolve=>{server.close(resolve);for(const request of upstreams)request.destroy();for(const socket of connections)socket.destroy();});}};
}
module.exports={createAssetResponder,resolveStaticFile,proxyRequest,createHttpFront,uiManifest,mime};
