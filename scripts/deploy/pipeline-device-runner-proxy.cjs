'use strict';
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto'),{createRequire}=require('node:module');
const {endpoint,regular}=require('./pipeline-device-files.cjs');
/** Private runner transport only; human requests retain consolidated cloud auth. */
function createDeviceRunnerProxy(config){
 const dependency=createRequire(path.join(config.runnerDependencyRoot||config.repo,'package.json'));
 if(dependency('ws/package.json').version!=='8.21.0')throw Error('Reviewed original runner transport required');
 const WebSocket=dependency('ws'),server=new WebSocket.WebSocketServer({noServer:true,maxPayload:2*1024*1024}),pairs=new Set();
 const read=name=>regular(config[name],32768).toString().trim();
 const equal=(a,b)=>crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a??'')).digest(),crypto.createHash('sha256').update(String(b??'')).digest());
 function headers(req){const ingress=read('ingressCredentialPath'),build=read('buildCredentialPath'),command=read('commandCredentialPath');
  if(!equal(req.headers['x-aglit-pipeline-ingress'],ingress)||!['Bearer '+build,'Bearer '+command].some(token=>equal(req.headers.authorization,token)))return;
  return {Authorization:req.headers.authorization,'x-aglit-pipeline-ingress':ingress,'Content-Type':'application/json'};
 }
 function active(){const marker=path.join(config.stateDirectory,'device-service/endpoint.json');const committed=fs.existsSync(path.join(config.stateDirectory,'device-service/authority.json'));if(!fs.existsSync(marker)){if(committed)throw Error('Original active device unavailable');return null;}const value=endpoint(config);if(value.epoch===null&&committed)throw Error('Original active device reconnecting');return value.epoch===null?null:value;}
 async function handle(req,res){
  if(req.url!=='/api/pipeline/runner')return false;
  res.setHeader('Cache-Control','private, no-store');res.setHeader('Content-Type','application/json');
  const auth=headers(req);if(req.method!=='POST'||!auth){res.writeHead(401);res.end('{"error":"Runner authentication required"}');return true;}
  let body=Buffer.alloc(0);for await(const chunk of req){body=Buffer.concat([body,chunk]);if(body.length>128000){res.writeHead(413);res.end('{}');return true;}}
  let native;try{native=active();}catch{res.writeHead(503);res.end('{"error":"Original Pipeline device is unavailable"}');return true;}
  if(native){
   await new Promise(resolve=>{const upstream=http.request({socketPath:native.socketPath,path:'/api/pipeline/runner',method:'POST',headers:{...auth,'Content-Length':body.length},timeout:25000},response=>{let bytes=Buffer.alloc(0);response.on('data',chunk=>{bytes=Buffer.concat([bytes,chunk]);if(bytes.length>8*1024*1024)upstream.destroy(Error('Bounded native response required'));});response.on('end',()=>{if(!res.headersSent){res.writeHead(response.statusCode);res.end(bytes);}resolve();});response.on('error',()=>upstream.destroy());});upstream.on('timeout',()=>upstream.destroy());upstream.on('error',()=>{if(!res.headersSent){res.writeHead(503);res.end('{"error":"Original Pipeline device is unavailable"}');}resolve();});upstream.end(body);});
  }else{
   const response=await fetch('https://pipeline.aglit.ai/api/pipeline/runner',{method:'POST',headers:auth,body,signal:AbortSignal.timeout(25000),redirect:'error'});res.writeHead(response.status);res.end(Buffer.from(await response.arrayBuffer()));
  }return true;
 }
 function upgrade(req,socket,head){
  void(async()=>{
   const url=new URL(req.url,'https://pipeline.internal'),auth=headers(req);
   if(req.headers.host!==new URL(config.privateOrigin).host||url.pathname!=='/api/pipeline/runner/connection'||[...url.searchParams.keys()].some(key=>key!=='channel')||!['builds','commands','inventory'].includes(url.searchParams.get('channel'))||!auth){socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');socket.destroy();return;}
   const native=active(),upstream=new WebSocket((native?'ws://pipeline.internal':'wss://pipeline.aglit.ai')+url.pathname+url.search,{headers:auth,...(native?{createConnection:()=>require('node:net').connect(native.socketPath)}:{}),handshakeTimeout:20000,maxPayload:2*1024*1024});
   let peer;const pair={upstream,get peer(){return peer;}};pairs.add(pair);
   const stop=()=>{pairs.delete(pair);if(peer)peer.close(1012,'Reconnect original Pipeline service');else socket.destroy();upstream.close(1001,'Runner transport closed');};
   upstream.on('open',()=>{if(socket.destroyed)return upstream.close();server.handleUpgrade(req,socket,head,ws=>{peer=ws;for(const value of early.splice(0))peer.send(value);ws.on('message',(bytes,binary)=>{if(binary||bytes.length>128000)return ws.close(1008,'Invalid runner frame');if(upstream.readyState===WebSocket.OPEN)upstream.send(bytes.toString());else ws.close(1012,'Reconnect original device');});ws.on('close',stop);ws.on('error',stop);});});
   // The upstream wake can arrive before the local handshake completes. Queue
   // only this bounded handshake burst, then preserve message order.
   const early=[];
   upstream.on('message',(bytes,binary)=>{if(binary||bytes.length>2*1024*1024)return upstream.close(1008,'Invalid runner response');if(peer?.readyState===WebSocket.OPEN){for(const value of early.splice(0))peer.send(value);peer.send(bytes.toString());}else if(early.length<8)early.push(bytes.toString());else upstream.close(1008,'Runner handshake exceeded bound');});
   upstream.on('error',stop);upstream.on('close',stop);socket.on('close',()=>{if(!peer)stop();});
   upstream.on('unexpected-response',(_request,response)=>{response.resume();stop();});
  })().catch(()=>socket.destroy());
 }
 return {handle,upgrade,close(){for(const pair of pairs){pair.peer?.close(1012,'Original private bridge stopping');pair.upstream.close(1001,'Original bridge stopping');}server.close();}};
}
module.exports={createDeviceRunnerProxy};
