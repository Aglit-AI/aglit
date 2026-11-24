const net=require('node:net');
const {channel}=require('./relay-channel.cjs');
function createRelay({Response,WebSocketPair,fetch,getIdentity}){
 const devices=new Map();let stopping=false;
 async function connect(request){
  const id=request.headers.get('x-aglit-relay-device-id'),fingerprint=request.headers.get('x-aglit-relay-fingerprint');
  if(stopping||!id||!fingerprint)return new Response(null,{status:503});
  if(devices.has(id)||devices.size>=256)return new Response(null,{status:409});
  const entry={fingerprint,server:null,pipe:null,port:0,checking:false};devices.set(id,entry);
  function cleanup(){if(devices.get(id)!==entry)return;devices.delete(id);clearInterval(entry.timer);entry.server?.close();entry.pipe?.close();}
  try{
   const identity=await getIdentity(id);if(stopping||devices.get(id)!==entry){cleanup();return new Response(null,{status:503});}if(!identity||identity.publicKeyFingerprint!==fingerprint){cleanup();return new Response(null,{status:403});}
   const pair=new WebSocketPair();pair[1].accept();
   entry.pipe=channel(pair[1],{initiator:true,onClose:cleanup});
   entry.server=net.createServer({allowHalfOpen:true,highWaterMark:65536},tcp=>entry.pipe.open(tcp));
   await new Promise((resolve,reject)=>{entry.server.once('error',reject);entry.server.listen(0,'127.0.0.1',resolve);});
   if(stopping||devices.get(id)!==entry){entry.server.close();entry.pipe.close();return new Response(null,{status:503});}
   entry.port=entry.server.address().port;
   entry.timer=setInterval(async()=>{if(entry.checking)return;entry.checking=true;try{const current=await getIdentity(id);if(!current||current.publicKeyFingerprint!==fingerprint)cleanup();}catch{cleanup();}finally{entry.checking=false;}},5000);entry.timer.unref();
   return new Response(null,{status:101,webSocket:pair[0],headers:{'sec-websocket-protocol':'aglit-relay-v1'}});
  }catch{cleanup();return new Response(null,{status:503});}
 }
 return {
  async fetch(request){
   const url=new URL(request.url);
   if(url.hostname==='relay-connect.internal'&&url.pathname==='/connect'&&request.headers.get('Upgrade')?.toLowerCase()==='websocket'&&request.headers.has('x-aglit-relay-fingerprint'))return connect(request);
   if(url.hostname!=='relay.internal')return new Response(null,{status:400});
   const id=request.headers.get('x-aglit-relay-device-id'),entry=devices.get(id);
   if(!entry?.port)return new Response('device_offline',{status:503,headers:{'cache-control':'no-store'}});
   // Read the authoritative enrollment before every new stream, not just at upgrade.
   const identity=await getIdentity(id).catch(()=>null);
   if(!identity||identity.publicKeyFingerprint!==entry.fingerprint){entry.pipe.close();return new Response(null,{status:403});}
   url.protocol='http:';url.hostname='127.0.0.1';url.port=String(entry.port);
   const headers=new Headers(request.headers);headers.delete('host');headers.delete('x-aglit-relay-device-id');headers.delete('x-aglit-relay-fingerprint');
   try{return await fetch(url,{method:request.method,headers,body:['GET','HEAD'].includes(request.method)?undefined:request.body,duplex:'half',redirect:'manual',signal:request.signal});}
   catch{return new Response('device_connection_interrupted',{status:502,headers:{'cache-control':'no-store'}});}
  },
  close(){stopping=true;for(const entry of devices.values())entry.pipe?.close();devices.clear();},
 };
}
module.exports={createRelay};
