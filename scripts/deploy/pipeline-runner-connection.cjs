const crypto = require('crypto');
const path = require('node:path');
const {createRequire} = require('node:module');
/** One authenticated, reconnecting connection per runner. Never replays an ambiguous RPC. */
class PipelineRunnerConnection {
 constructor({endpoint,token,ingress,channel,dependencyRoot=path.resolve(__dirname,'../..')}) {
  const dependencyRequire=createRequire(path.join(dependencyRoot,'package.json'));
  if(dependencyRequire('ws/package.json').version!=='8.21.0')throw Error('Pipeline requires the reviewed ws dependency');
  this.WebSocket=dependencyRequire('ws');
  this.channel=channel;
  this.httpEndpoint=endpoint;
  this.endpoint=endpoint.replace(/^https:/,'wss:')+'/connection?channel='+encodeURIComponent(channel);
  this.headers={Authorization:'Bearer '+token,'x-aglit-pipeline-ingress':ingress};
  this.pending=new Map();this.httpControllers=new Set();this.wakePending=true;this.waiters=new Set();this.stopped=false;this.retry=1000;
  this.connect();
 }
 get ready(){return !this.stopped&&(this.httpFallback||this.socket?.readyState===this.WebSocket.OPEN);}
 get qualifiedNativeBuild(){
  const value=this.qualifiedNative;
  return this.channel==='builds'&&!this.httpFallback&&this.ready&&value?.socket===this.socket&&performance.now()-value.receivedAt<90000?value.proof:undefined;
 }
 wake(){this.wakePending=true;for(const resolve of this.waiters)resolve();this.waiters.clear();}
 async waitForWake(){this.qualificationEnabled=true;this.refreshNativeQualification();if(!this.wakePending&&!this.stopped)await new Promise(resolve=>this.waiters.add(resolve));if(this.failure)throw this.failure;this.wakePending=false;}
 async refreshNativeQualification(){
  const windows=process.platform==='win32',socket=this.socket;
  if(!this.qualificationEnabled||this.qualificationPending||!(windows?this.nativeWindowsQualificationVersion===2:this.nativeQualificationSupported)||this.httpFallback||socket?.readyState!==this.WebSocket.OPEN||Date.now()-(this.lastQualificationAttempt||0)<60000)return;
  const clock=this.nativeServerClock,clockAge=clock?performance.now()-clock.receivedAt:NaN;
  if(!clock||!(clockAge>=0&&clockAge<90000))return;
  this.lastQualificationAttempt=Date.now();
  this.qualificationPending=true;
  try{
   const qualification=windows
    ?await require('./pipeline-windows-listener-handoff.cjs').nativeWindowsDesktopQualification(this.channel,{supportedVersion:this.nativeWindowsQualificationVersion})
    :require('./pipeline-native-desktop-qualification.cjs').nativeDesktopQualification(this.channel);
   // Native Windows admission is asynchronous. Never send its receipt on a
   // replacement connection or after the authenticated capability disappeared.
   // The last authenticated response time is a conservative lower bound. Never
   // extrapolate server time with a VM's local wall or monotonic clock.
   const age=performance.now()-clock.receivedAt;
   if(qualification&&age>=0&&age<90000&&!this.stopped&&!this.httpFallback&&this.socket===socket&&socket.readyState===this.WebSocket.OPEN&&(windows?this.nativeWindowsQualificationVersion===2:this.nativeQualificationSupported)){
    this.nativeQualificationAck={socket,checkedAt:clock.serverCheckedAt,proof:{...qualification.proof,checkedAt:clock.serverCheckedAt}};
    socket.send(JSON.stringify({type:'native-desktop-qualification',...qualification,serverClock:1,proof:{...qualification.proof,checkedAt:clock.serverCheckedAt}}));
   }
  }catch{/* Missing or changed native custody remains unqualified; normal host work continues. */}
  finally{this.qualificationPending=false;}
 }
 connect(){
  if(this.stopped)return;
  this.nativeServerClock=undefined;this.nativeQualificationAck=undefined;this.qualifiedNative=undefined;
  const socket=this.socket=new this.WebSocket(this.endpoint,{headers:this.headers,handshakeTimeout:20000,maxPayload:1000000});
  socket.on('open',()=>{this.nativeQualificationSupported=false;this.nativeWindowsQualificationVersion=undefined;this.lastQualificationAttempt=0;clearInterval(this.qualificationWake);this.qualificationWake=setInterval(()=>{this.refreshNativeQualification();this.wake();},60000);this.httpFallback=false;clearInterval(this.httpWake);this.httpWake=undefined;this.retry=1000;this.wake();this.alive=true;this.ping=setInterval(()=>{if(!this.alive)return socket.terminate();this.alive=false;socket.ping();},60000);});
  socket.on('pong',()=>{this.alive=true;});
  socket.on('message',data=>{
   let frame;try{frame=JSON.parse(data.toString());}catch{return socket.close(1008,'Invalid runner response');}
   if(frame.type==='wake'){if(frame.nativeDesktopQualification===1)this.nativeQualificationSupported=true;if(frame.nativeWindowsDesktopQualification===2)this.nativeWindowsQualificationVersion=2;this.wake();return;}
   if(frame.type==='native-desktop-qualified'){
    const expected=this.nativeQualificationAck;
    if(this.socket===socket&&expected?.socket===socket&&frame.qualificationCheckedAt===expected.checkedAt&&Object.keys(frame).sort().join(',')==='qualificationCheckedAt,serverCheckedAt,type'){
     this.qualifiedNative={socket,proof:expected.proof,receivedAt:performance.now()};
     this.nativeQualificationAck=undefined;
     this.nativeServerClock=Number.isSafeInteger(frame.serverCheckedAt)&&frame.serverCheckedAt>0?{serverCheckedAt:frame.serverCheckedAt,receivedAt:performance.now()}:undefined;
    }
    return;
   }
   if(frame.type!=='response'||typeof frame.id!=='string')return socket.close(1008,'Invalid runner response');
   const pending=this.pending.get(frame.id);if(!pending)return;
   if(this.socket===socket)this.nativeServerClock=Number.isSafeInteger(frame.serverCheckedAt)&&frame.serverCheckedAt>0?{serverCheckedAt:frame.serverCheckedAt,receivedAt:performance.now()}:undefined;
   this.pending.delete(frame.id);clearTimeout(pending.timer);
   if(frame.status>=200&&frame.status<300)pending.resolve(frame.body);
   else{const error=Error(frame.body?.error||'Pipeline request failed');error.status=frame.status;pending.reject(error);}
  });
  // Keep diagnostics free of credentials and transport headers.
  socket.on('error',()=>{});
  socket.on('unexpected-response',(_request,response)=>{
   if([401,403,404].includes(response.statusCode)){this.failure=Error('Pipeline authorization or connection route requires attention');this.stopped=true;this.wake();}
   let text='';response.on('data',bytes=>{if(text.length<256)text+=bytes.toString().slice(0,256-text.length);});
   response.on('end',()=>{
    // No RPC was sent on this rejected handshake. Use the original authenticated
    // HTTP API only for this explicit capacity response, never replay socket RPCs.
    if(!this.stopped&&response.statusCode===503&&text==='Runner connection limit'){
     this.httpFallback=true;if(!this.httpWake)this.httpWake=setInterval(()=>this.wake(),15000);this.wake();
    }
    socket.terminate();
   });response.resume();
  });
  socket.on('close',(code,reason)=>{
   if(this.socket===socket){this.nativeServerClock=undefined;this.nativeQualificationAck=undefined;this.qualifiedNative=undefined;}
   if(code===1008){
    // Record only fixed protocol diagnostics, never arbitrary peer text or headers.
    const detail=reason.toString();
    const nativeReasons=['Native qualification shape rejected','Native qualification timestamp future','Native qualification timestamp expired','Native qualification custody rejected'];
    this.failure=Error(nativeReasons.includes(detail)?detail:'Pipeline authorization or protocol requires attention');this.stopped=true;this.wake();
   }
   clearInterval(this.ping);clearInterval(this.qualificationWake);this.nativeQualificationSupported=false;this.nativeWindowsQualificationVersion=undefined;
   for(const pending of this.pending.values()){clearTimeout(pending.timer);pending.reject(Error('Pipeline connection closed; operation outcome unconfirmed'));}this.pending.clear();
   if(!this.stopped){const delay=Math.min(5000,this.retry+Math.floor(Math.random()*500));this.retry=Math.min(5000,this.retry*2);this.reconnect=setTimeout(()=>this.connect(),delay);}
  });
 }
 request(body){
  if(!this.ready)return Promise.reject(Error('Pipeline connection unavailable'));
  if(this.pending.size>=32)return Promise.reject(Error('Pipeline connection is busy'));
  const id=crypto.randomUUID(),frame=JSON.stringify({type:'request',id,body});
  if(Buffer.byteLength(frame)>128000)return Promise.reject(Error('Runner request is too large'));
  if(this.httpFallback)return this.requestHttp(body);
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('Pipeline request timed out; operation outcome unconfirmed'));},20000);
   this.pending.set(id,{resolve,reject,timer});
   this.socket.send(frame,error=>{if(error){clearTimeout(timer);this.pending.delete(id);reject(Error('Pipeline send failed; operation outcome unconfirmed'));}});
  });
 }
 async requestHttp(body){
  if(this.httpControllers.size>=32)throw Error('Pipeline connection is busy');
  const controller=new AbortController();this.httpControllers.add(controller);
  const timer=setTimeout(()=>controller.abort(),20000);
  try{
   const response=await fetch(this.httpEndpoint,{method:'POST',headers:{...this.headers,'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:controller.signal});
   if([401,403].includes(response.status)){this.failure=Error('Pipeline authorization requires attention');this.stopped=true;this.wake();}
   if(!response.ok){const error=Error('Pipeline request failed');error.status=response.status;throw error;}
   return await response.json();
  }catch(error){if(error.status)throw error;throw Error('Pipeline HTTP operation outcome unconfirmed');}
  finally{clearTimeout(timer);this.httpControllers.delete(controller);}
 }
 close(){this.stopped=true;clearTimeout(this.reconnect);clearInterval(this.ping);clearInterval(this.httpWake);clearInterval(this.qualificationWake);for(const controller of this.httpControllers)controller.abort();this.wake();this.socket?.terminate();}
}
module.exports={PipelineRunnerConnection};
