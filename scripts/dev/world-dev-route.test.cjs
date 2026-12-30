'use strict';
const {ingress,route,name}=require('./world-dev-route.cjs');
const http=require('node:http'),http2=require('node:http2'),net=require('node:net'),tls=require('node:tls');
const fs=require('node:fs'),assert=require('node:assert/strict'),{once}=require('node:events');
const ip=process.env.TEST_PEER, dst=process.env.TEST_TARGET;
async function test(){
 const stub=http.createServer((req,res)=>{
   assert.equal(req.headers.host,name);
   assert.equal(req.headers['x-forwarded-for'],ip);
   assert.equal(req.headers['tailscale-user-login'],undefined);
   assert.equal(req.headers.cookie,undefined);
   res.end('game');
 });
 stub.on('upgrade',(req,s)=>{
   assert.equal(req.headers['x-forwarded-for'],ip);
   s.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: fixture\r\n\r\n');
 });
 stub.listen(0,'127.0.0.1');
 await once(stub,'listening');
 const port=stub.address().port;
 const server=http2.createSecureServer({allowHTTP1:true,cert:fs.readFileSync('test.crt'),key:fs.readFileSync('test.key')},(req,res)=>{
   if(!route(req,res,undefined,ing,port))res.end('console');
 });
 server.on('upgrade',(req,s,b)=>route(req,s,b,ing,port));
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 const ing=ingress(server,0);
 await once(ing.listener,'listening');
 async function open(sni,proto='http/1.1'){
   const raw=net.connect(ing.listener.address().port,'127.0.0.1');
   await once(raw,'connect');
   raw.write('PROXY TCP4 '+ip+' '+dst+' 5050 443\r\n');
   const s=tls.connect({socket:raw,servername:sni,ca:fs.readFileSync('test.crt'),ALPNProtocols:[proto]});
   await once(s,'secureConnect');
   return s;
 }
 async function get(sni,host,extra='',path='/'){
   const s=await open(sni);
   let b='';
   s.on('data',d=>b+=d);
   s.write('GET '+path+' HTTP/1.1\r\nHost: '+host+'\r\nX-Forwarded-For: 192.0.2.1\r\nCookie: other=fixture\r\nTailscale-User-Login: fixture\r\n'+extra+'Connection: close\r\n\r\n');
   await once(s,'close');
   return b;
 }
 const other='console.example';
 assert.match(await get(name,name),/game/);
 assert.match(await get(other,other),/console/);
 assert.match(await get(other,name),/403/);
 assert.match(await get(name,name,'Tailscale-Funnel-Request: true\r\n'),/403/);
 const w=await open(name);
 w.write('GET /ws HTTP/1.1\r\nHost: '+name+'\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nOrigin: https://'+name+'\r\n\r\n');
 assert.match(String((await once(w,'data'))[0]),/101 Switching/);
 w.destroy();
 const h2=await open(name,'h2');
 const client=http2.connect('https://'+name,{createConnection:()=>h2});
 const stream=client.request({':path':'/save/status'});
 let data='';
 stream.on('data',b=>data+=b);
 await once(stream,'end');
 assert.equal(data,'game');
 client.close();
 console.log('Dev HTTPS, HTTP/2 save, WS, peer replacement, Console fallback, SNI mismatch and Funnel refusal passed');
}
setTimeout(()=>process.exit(2),10000).unref();
test().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
