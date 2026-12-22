const crypto=require('node:crypto'),WebSocket=require('ws');
const {channel}=require('./channel.cjs');
const {attachHttpRelay}=require('./http-desktop.cjs');
const {RELAY_WINDOW,WINDOW_HEADER}=require('./http-flow.cjs');
const {PROTOCOL: sharedRelayProtocol, MAX_FRAME_BYTES, ROUTE_BYTES}=require('./http-frames.cjs');
const {GENERATED_PUBLIC_API_ROUTE_SPECS}=require('../../../public-api-client/src/generated-routes.ts');
const route=GENERATED_PUBLIC_API_ROUTE_SPECS['/devices/relay'];
const CONNECT_PATH=(route.target==='api'?'/api':'')+route.pathTemplate;
function startDeviceRelay(config){
 const origin=new URL(config.serverOrigin);
 if(origin.origin!==config.serverOrigin||origin.username||origin.password||(origin.protocol!=='https:'&&!(config.allowLoopbackHttp&&origin.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(origin.hostname)))||!Number.isSafeInteger(config.localPort)||config.localPort<1024||config.localPort>65535||typeof config.sign!=='function'||typeof config.deviceId!=='string'||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(config.deviceId))throw Error('invalid_device_relay');
 let stopping=false,current,retry,connected=false,resolveReady,rejectReady,finish;
 const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});ready.catch(()=>{});
 const done=new Promise(resolve=>{finish=resolve;});
 const deadline=setTimeout(()=>rejectReady(Error('Company relay connection timed out')),12000);deadline.unref?.();
 function stop(){if(stopping)return;stopping=true;connected=false;clearTimeout(deadline);clearTimeout(retry);current?.pipe?.close();current?.socket?.terminate();rejectReady(Error('Company relay stopped'));finish();}
 function attempt(){
  if(stopping)return;
  const timestamp=new Date().toISOString(),nonce=crypto.randomBytes(24).toString('base64url'),bodySha256=crypto.createHash('sha256').update('').digest('hex');
  const canonical=['method=GET','path='+CONNECT_PATH,'timestamp='+timestamp,'nonce='+nonce,'deviceId='+config.deviceId,'bodySha256='+bodySha256].join('\n');
  const url=new URL(CONNECT_PATH,origin);url.protocol=url.protocol==='https:'?'wss:':'ws:';
  const socket=new WebSocket(url,config.shared ? sharedRelayProtocol : 'aglit-relay-v1',{ca:config.ca,followRedirects:false,handshakeTimeout:10000,maxPayload:config.shared ? MAX_FRAME_BYTES+ROUTE_BYTES : 65540,perMessageDeflate:false,headers:{'x-aglit-device-id':config.deviceId,'x-aglit-request-timestamp':timestamp,'x-aglit-request-nonce':nonce,'x-aglit-signed-path':CONNECT_PATH,'x-aglit-body-sha256':bodySha256,'x-aglit-request-signature':config.sign(Buffer.from(canonical)),'x-aglit-signature-version':'v1','x-aglit-signature-algorithm':'RSA-SHA256',...(config.shared?{[WINDOW_HEADER]:String(RELAY_WINDOW)}:{})}});
  const owned={socket,pipe:null};current=owned;
  // A half-open socket never emits 'close'; ping it so a dead relay reconnects instead of reading as connected.
  // A busy socket can answer one ping late, behind queued data. Any traffic from the relay proves it is alive.
  let missed=0,openedAt=0,cause=null;const heard=()=>{missed=0;};
  const liveness=setInterval(()=>{if(missed>=2){cause='relay_silent';return socket.terminate();}missed++;try{socket.ping();}catch{cause='ping_failed';socket.terminate();}},30000);liveness.unref?.();
  socket.on('pong',heard);socket.on('message',heard);
  socket.on('open',()=>{if(stopping)return socket.terminate();owned.pipe=config.shared ? attachHttpRelay(socket,config.localPort) : channel(socket,{initiator:false,target:config.localPort});connected=true;openedAt=Date.now();clearTimeout(deadline);resolveReady();config.onState?.(true);});
  socket.on('error',error=>{cause??=error.code||error.message;});
  socket.on('unexpected-response',(_request,response)=>{cause='refused_'+response.statusCode;response.resume();socket.terminate();});
  socket.on('close',(code,reason)=>{clearInterval(liveness);if(!stopping)console.warn('[DeviceRelay] Relay disconnected '+JSON.stringify({code,reason:String(reason||''),cause,connectedMs:openedAt?Date.now()-openedAt:null,requests:owned.pipe?.active??0,unsentBytes:socket.bufferedAmount}));owned.pipe?.close();if(current===owned){connected=false;config.onState?.(false);if(!stopping){retry=setTimeout(attempt,2000+Math.floor(Math.random()*2000));retry.unref?.();}}});
 }
 attempt();return {ready,done,stop,get connected(){return connected;}};
}
module.exports={startDeviceRelay,sharedRelayProtocol};
