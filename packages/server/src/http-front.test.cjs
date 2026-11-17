
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const {WebSocketServer,WebSocket}=require('ws');
const {createHttpFront,uiManifest}=require('./http-front.cjs');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
test('full frontend serves UI and deep links, proxies auth/stream/WS, rejects hostile requests, and closes connections',async t=>{
 const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'server-front-test-'));
 fs.mkdirSync(path.join(dir,'assets/assets'),{recursive:true});
 const files={'assets/index.html':'<!doctype html><title>Local Console</title>','assets/assets/abcdefgh.js':'export const origin=window.location.origin;'};
 for(const [file,bytes] of Object.entries(files))fs.writeFileSync(path.join(dir,file),bytes);
 fs.writeFileSync(path.join(dir,'ui-manifest.json'),JSON.stringify({version:1,files:Object.fromEntries(Object.entries(files).map(([p,b])=>[p,hash(b)]))}));
 const origin='https://company.example';
 const upstream=http.createServer((req,res)=>{
  if(req.url==='/auth/providers'){assert.equal(req.headers.host,'company.example');assert.equal(req.headers['x-forwarded-proto'],'https');assert.equal(req.headers.forwarded,undefined);res.setHeader('content-type','application/json');res.end('{"providers":[{"id":"company"}]}');}
  else if(req.url==='/stream'){res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: first\n\n');setTimeout(()=>res.end('data: last\n\n'),10);}
  else{res.writeHead(401).end('authorization required');}
 });
 const ws=new WebSocketServer({server:upstream});ws.on('connection',socket=>socket.on('message',bytes=>socket.send(bytes)));
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
 const front=await createHttpFront({directory:dir,origin,port:0,upstreamPort:upstream.address().port});
 t.after(async()=>{await front.stop();for(const client of ws.clients)client.terminate();ws.close();await new Promise(resolve=>upstream.close(resolve));fs.rmSync(dir,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+front.server.address().port;
 const get=(url,options={})=>fetch(base+url,{...options,headers:{host:'company.example',...options.headers}});
 for(const url of ['/','/remote-access/','/chats/example','/login']){const response=await get(url);assert.equal(response.status,200);assert.match(await response.text(),/Local Console/);assert.equal(response.headers.get('cache-control'),'no-store');}
 const chunk=await get('/remote-access/assets/abcdefgh.js');assert.equal(chunk.status,200);assert.match(chunk.headers.get('cache-control'),/immutable/);
 assert.equal((await get('/remote-access/assets/abcdefgh.js',{headers:{'if-none-match':chunk.headers.get('etag')}})).status,304);
 assert.equal((await get('/auth/providers',{headers:{forwarded:'host=attacker.example'}})).status,200);
 assert.equal(await (await get('/stream')).text(),'data: first\n\ndata: last\n\n');
 assert.equal((await get('/api/private')).status,401);
 assert.equal((await get('/oauth/callback?state=aglit-native.test')).status,401);
 assert.equal((await get('/assets/missing.js')).status,401);
 const hostile=await new Promise(resolve=>{http.get(base+'/',{headers:{host:'attacker.example'}},res=>{res.resume();resolve(res.statusCode);});});assert.equal(hostile,400);
 const traversal=await new Promise(resolve=>{http.get(base+'/%2e%2e%2fsecret',{headers:{host:'company.example'}},res=>{res.resume();resolve(res.statusCode);});});assert.equal(traversal,400);
 const socket=new WebSocket(base.replace('http:','ws:')+'/socket',{headers:{host:'company.example'}});
 await new Promise((resolve,reject)=>{socket.once('open',resolve);socket.once('error',reject);});
 socket.send('round trip');assert.equal(String(await new Promise(resolve=>socket.once('message',resolve))),'round trip');
 const closed=new Promise(resolve=>socket.once('close',resolve));await front.stop();await closed;
 assert.equal(front.server.listening,false);
 fs.writeFileSync(path.join(dir,'assets/index.html'),'tampered');
 assert.throws(()=>uiManifest(dir),/server_ui_invalid/);
});
