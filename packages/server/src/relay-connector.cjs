const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const WebSocket=require('ws');
const {readPrivate}=require('./private-files.cjs');
const {channel}=require('./relay-channel.cjs');
const {GENERATED_PUBLIC_API_ROUTE_SPECS}=require('../../public-api-client/src/generated-routes.ts');
const route=GENERATED_PUBLIC_API_ROUTE_SPECS['/devices/relay'];
const CONNECT_PATH=(route.target==='api'?'/api':'')+route.pathTemplate;
async function connectDevice(file){
 const config=JSON.parse(readPrivate(path.resolve(file)));
 if(!config||Object.keys(config).some(k=>!['serverOrigin','deviceId','localPort','identityFile','allowLoopbackHttp','trustedCaFile'].includes(k))||typeof config.serverOrigin!=='string'||typeof config.deviceId!=='string'||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(config.deviceId)||!Number.isSafeInteger(config.localPort)||config.localPort<1024||config.localPort>65535||typeof config.identityFile!=='string'||config.allowLoopbackHttp!==undefined&&typeof config.allowLoopbackHttp!=='boolean')throw Error('invalid_connector_config');
 const origin=new URL(config.serverOrigin);
 if(origin.origin!==config.serverOrigin||origin.username||origin.password||(origin.protocol!=='https:'&&!(config.allowLoopbackHttp&&origin.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(origin.hostname))))throw Error('invalid_connector_config');
 const key=crypto.createPrivateKey(readPrivate(path.resolve(config.identityFile)));
 if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails.modulusLength<2048)throw Error('invalid_connector_identity');
 const ca=config.trustedCaFile?readPrivate(path.resolve(config.trustedCaFile)):undefined;
 let stopping=false,current,retry;let finish;const done=new Promise(resolve=>{finish=resolve;});
 function stop(){if(stopping)return;stopping=true;clearTimeout(retry);current?.pipe?.close();current?.socket?.terminate();finish();}
 process.once('SIGINT',stop);process.once('SIGTERM',stop);process.once('disconnect',stop);
 process.on('message',message=>{if(message?.kind==='aglit-server-stop-v1')stop();});
 function attempt(){
  if(stopping)return;
  const timestamp=new Date().toISOString(),nonce=crypto.randomBytes(24).toString('base64url'),bodySha256=crypto.createHash('sha256').update('').digest('hex');
  const canonical=['method=GET','path='+CONNECT_PATH,'timestamp='+timestamp,'nonce='+nonce,'deviceId='+config.deviceId,'bodySha256='+bodySha256].join('\n');
  const url=new URL(CONNECT_PATH,origin);url.protocol=url.protocol==='https:'?'wss:':'ws:';
  const socket=new WebSocket(url,'aglit-relay-v1',{ca,followRedirects:false,handshakeTimeout:10000,maxPayload:65540,perMessageDeflate:false,headers:{'x-aglit-device-id':config.deviceId,'x-aglit-request-timestamp':timestamp,'x-aglit-request-nonce':nonce,'x-aglit-signed-path':CONNECT_PATH,'x-aglit-body-sha256':bodySha256,'x-aglit-request-signature':crypto.sign('RSA-SHA256',Buffer.from(canonical),key).toString('base64'),'x-aglit-signature-version':'v1','x-aglit-signature-algorithm':'RSA-SHA256'}});
  const owned={socket,pipe:null};current=owned;
  socket.on('open',()=>{if(stopping)return socket.terminate();owned.pipe=channel(socket,{initiator:false,target:config.localPort});console.log('Aglit outbound device relay connected.');});
  socket.on('error',()=>{});
  socket.on('unexpected-response',(_request,response)=>{response.resume();socket.terminate();});
  socket.on('close',()=>{owned.pipe?.close();if(!stopping&&current===owned)retry=setTimeout(attempt,2000+Math.floor(Math.random()*2000));});
 }
 attempt();await done;
}
module.exports={connectDevice};
