const crypto = require('crypto');
const path = require('node:path');
const {createRequire} = require('node:module');
/** One authenticated, reconnecting connection per runner. Never replays an ambiguous RPC. */
class PipelineRunnerConnection {
 constructor({endpoint,token,ingress,channel,dependencyRoot=path.resolve(__dirname,'../..')}) {
  const dependencyRequire=createRequire(path.join(dependencyRoot,'package.json'));
  if(dependencyRequire('ws/package.json').version!=='8.21.0')throw Error('Pipeline requires the reviewed ws dependency');
  this.WebSocket=dependencyRequire('ws');
  this.endpoint=endpoint.replace(/^https:/,'wss:')+'/connection?channel='+encodeURIComponent(channel);
  this.headers={Authorization:'Bearer '+token,'x-aglit-pipeline-ingress':ingress};
  this.pending=new Map();this.wakePending=true;this.waiters=new Set();this.stopped=false;this.retry=1000;
  this.connect();
 }
 get ready(){return this.socket?.readyState===this.WebSocket.OPEN;}
 wake(){this.wakePending=true;for(const resolve of this.waiters)resolve();this.waiters.clear();}
 async waitForWake(){if(!this.wakePending&&!this.stopped)await new Promise(resolve=>this.waiters.add(resolve));if(this.failure)throw this.failure;this.wakePending=false;}
 connect(){
  if(this.stopped)return;
  const socket=this.socket=new this.WebSocket(this.endpoint,{headers:this.headers,handshakeTimeout:20000,maxPayload:1000000});
  socket.on('open',()=>{this.retry=1000;this.wake();this.alive=true;this.ping=setInterval(()=>{if(!this.alive)return socket.terminate();this.alive=false;socket.ping();},60000);});
  socket.on('pong',()=>{this.alive=true;});
  socket.on('message',data=>{
   let frame;try{frame=JSON.parse(data.toString());}catch{return socket.close(1008,'Invalid runner response');}
   if(frame.type==='wake'){this.wake();return;}
   if(frame.type!=='response'||typeof frame.id!=='string')return socket.close(1008,'Invalid runner response');
   const pending=this.pending.get(frame.id);if(!pending)return;
   this.pending.delete(frame.id);clearTimeout(pending.timer);
   if(frame.status>=200&&frame.status<300)pending.resolve(frame.body);
   else{const error=Error(frame.body?.error||'Pipeline request failed');error.status=frame.status;pending.reject(error);}
  });
  // Keep diagnostics free of credentials and transport headers.
  socket.on('error',()=>{});
  socket.on('unexpected-response',(_request,response)=>{
   if([401,403,404].includes(response.statusCode)){this.failure=Error('Pipeline authorization or connection route requires attention');this.stopped=true;this.wake();}
   response.resume();socket.terminate();
  });
  socket.on('close',code=>{
   if(code===1008){this.failure=Error('Pipeline authorization or protocol requires attention');this.stopped=true;this.wake();}
   clearInterval(this.ping);
   for(const pending of this.pending.values()){clearTimeout(pending.timer);pending.reject(Error('Pipeline connection closed; operation outcome unconfirmed'));}this.pending.clear();
   if(!this.stopped){const delay=Math.min(5000,this.retry+Math.floor(Math.random()*500));this.retry=Math.min(5000,this.retry*2);this.reconnect=setTimeout(()=>this.connect(),delay);}
  });
 }
 request(body){
  if(!this.ready)return Promise.reject(Error('Pipeline connection unavailable'));
  if(this.pending.size>=32)return Promise.reject(Error('Pipeline connection is busy'));
  const id=crypto.randomUUID(),frame=JSON.stringify({type:'request',id,body});
  if(Buffer.byteLength(frame)>128000)return Promise.reject(Error('Runner request is too large'));
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('Pipeline request timed out; operation outcome unconfirmed'));},20000);
   this.pending.set(id,{resolve,reject,timer});
   this.socket.send(frame,error=>{if(error){clearTimeout(timer);this.pending.delete(id);reject(Error('Pipeline send failed; operation outcome unconfirmed'));}});
  });
 }
 close(){this.stopped=true;clearTimeout(this.reconnect);clearInterval(this.ping);this.wake();this.socket?.terminate();}
}
module.exports={PipelineRunnerConnection};
