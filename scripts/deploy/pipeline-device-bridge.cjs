'use strict';
const {EventEmitter}=require('node:events');
const crypto=require('node:crypto');
/** One original-device connection. It never retries an operation after sending it. */
function createPipelineDeviceBridge({WebSocket,endpoint,headers,source,privateKey,protocol,getRuntime,getEpoch=()=>null,restore,prepareTransfer,startTransfer}){
 let socket,timer,ping,stopped=false,ready=false,retry=1000,alive=true;
 const pending=new Map(),runners=new Map();
 const send=value=>{const text=JSON.stringify(value);if(Buffer.byteLength(text)>protocol.pipelineDeviceFrameLimit||socket?.readyState!==WebSocket.OPEN)throw Error('Original Pipeline device transport unavailable');socket.send(text);};
 function requestAuthority(body){if(!ready)return Promise.reject(Error('Original authority unavailable'));if(pending.size>=4)return Promise.reject(Error('Original authority busy'));
  const id=crypto.randomUUID();return new Promise((resolve,reject)=>{const deadline=setTimeout(()=>{pending.delete(id);reject(Error('Original authority outcome unconfirmed'));},20000);pending.set(id,{resolve,reject,deadline});try{send({type:'device-request',id,body});}catch(error){clearTimeout(deadline);pending.delete(id);reject(error);}});
 }
 async function activate(){
  const authority=await requestAuthority({action:'status'});
  if(authority.location!=='device')return authority;
  const seal=await restore(authority);
  if(!seal||seal.epoch!==authority.epoch||seal.manifestHash!==authority.manifestHash||seal.chain!==authority.chain)throw Error('Original local authority seal unavailable');
  send({type:'activated',epoch:seal.epoch,manifestHash:seal.manifestHash});return authority;
 }
 function closeRunners(){for(const runner of runners.values())runner.remoteClose();runners.clear();}
 async function onFrame(frame,current){
  if(current!==socket)return;
  if(frame.type==='challenge'){
   // A claimed epoch never activates forwarding. Verify the persisted source
   // seal after ready, then explicitly acknowledge native activation.
   const epoch=getEpoch(),signature=crypto.sign('RSA-SHA256',Buffer.from(protocol.deviceProofPayload(frame.nonce,source,epoch)),privateKey).toString('base64');
   send({type:'hello',version:1,deviceId:protocol.pipelineControllerId,source,epoch,nonce:frame.nonce,signature});return;
  }
  if(frame.type==='ready'){
   ready=true;retry=1000;const authority=await activate();
   if(authority.location==='moving'&&frame.transferId){if(await prepareTransfer(frame.transferId,requestAuthority))await startTransfer(frame.transferId,requestAuthority,activate);}return;
  }
  if(!ready)throw Error('Original Pipeline handshake required');
  if(frame.type==='device-response'){const p=pending.get(frame.id);if(p){clearTimeout(p.deadline);pending.delete(frame.id);frame.status===200?p.resolve(frame.body):p.reject(Error('Original Pipeline authority denied'));}return;}
  if(frame.type==='pong'){alive=true;return;}
  if(frame.type==='request'){
   let response;
   if(frame.operation==='service-prepare'){
    const body=frame.body,id=body.transferId;
    const valid=Object.keys(body).join(',')==='transferId'&&typeof id==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
    const prepared=valid&&await prepareTransfer(id,requestAuthority);response=Response.json({prepared,transferId:id},{status:prepared?200:409});
   }else{const runtime=getRuntime();response=runtime?.active?await runtime.dispatch({operation:frame.operation,body:frame.body,...(frame.actor?{actor:frame.actor}:{})}):Response.json({error:'Original Pipeline device unavailable'},{status:503});}
   if(current===socket)send({type:'response',id:frame.id,status:response.status,body:await response.json()});return;
  }
  if(frame.type==='transfer'){await startTransfer(frame.transferId,requestAuthority,activate);return;}
  if(frame.type==='runner-open'){
   const runtime=getRuntime();if(!runtime?.active)return send({type:'runner-close',socketId:frame.socketId,code:1013});
   runners.get(frame.socketId)?.remoteClose();const runner=new EventEmitter();runner.readyState=1;
   runner.send=message=>send({type:'runner-event',socketId:frame.socketId,message});
   runner.close=(code=1000)=>{if(runner.readyState!==1)return;runner.readyState=3;runners.delete(frame.socketId);send({type:'runner-close',socketId:frame.socketId,code});runner.emit('close');};
   runner.remoteClose=()=>{if(runner.readyState===1){runner.readyState=3;runner.emit('close');}};
   runners.set(frame.socketId,runner);
   const token=frame.scope==='build-runner'?headers.build:headers.command;
   await runtime.acceptRunner(new Request('https://pipeline.internal/api/pipeline/runner/connection?channel='+frame.channel,{headers:{Authorization:'Bearer '+token,'x-aglit-pipeline-ingress':headers.ingress,Upgrade:'websocket'}}),runner);return;
  }
  if(frame.type==='runner-message'){runners.get(frame.socketId)?.emit('message',Buffer.from(frame.message),false);return;}
  if(frame.type==='runner-close'){runners.get(frame.socketId)?.remoteClose();runners.delete(frame.socketId);return;}
  throw Error('Unexpected Pipeline device frame');
 }
 function connect(){if(stopped)return;
  const current=socket=new WebSocket(endpoint,{headers:{Authorization:'Bearer '+headers.build,'x-aglit-pipeline-ingress':headers.ingress},handshakeTimeout:20000,maxPayload:protocol.pipelineDeviceFrameLimit});
  current.on('open',()=>{alive=true;ping=setInterval(()=>{if(!alive)return current.terminate();alive=false;try{send({type:'ping'});}catch{current.terminate();}},60000);});
  current.on('message',(data,binary)=>{if(binary)return current.close(1008,'Closed Pipeline service frames required');let frame;try{frame=protocol.parseDeviceServerFrame(data.toString());}catch{return current.close(1008,'Pipeline service protocol requires inspection');}
   void onFrame(frame,current).catch(()=>{if(current===socket)current.close(1011,'Original Pipeline service requires inspection');});
  });
  current.on('error',()=>{});
  current.on('close',()=>{if(current!==socket)return;ready=false;clearInterval(ping);closeRunners();for(const p of pending.values()){clearTimeout(p.deadline);p.reject(Error('Original authority outcome unconfirmed'));}pending.clear();if(!stopped){timer=setTimeout(connect,retry+Math.floor(Math.random()*500));retry=Math.min(30000,retry*2);}});
 }
 connect();return {requestAuthority,get connected(){return ready;},stop(){stopped=true;clearTimeout(timer);clearInterval(ping);socket?.close(1000,'Original service stopping');closeRunners();for(const p of pending.values()){clearTimeout(p.deadline);p.reject(Error('Original service stopped'));}pending.clear();}};
}
module.exports={createPipelineDeviceBridge};
