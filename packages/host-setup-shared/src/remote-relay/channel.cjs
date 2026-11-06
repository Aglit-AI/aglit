const net=require('node:net');
const CHUNK=65536,MAX_STREAMS=32;
/** One bounded in-flight chunk per stream. ACK is sent only after the local
 * socket accepts the chunk; backpressure never grows an unbounded JS queue. */
function channel(socket,{initiator,target,onClose}){
 const streams=new Map();let nextId=1,closed=false,lastSeen=Date.now();
 const isNode=typeof socket.on==='function';
 const listen=(name,fn)=>isNode?socket.on(name,fn):socket.addEventListener(name,fn);
 const send=value=>{if(!closed)socket.send(typeof value==='string'?value:JSON.stringify(value));};
 const control=(kind,id)=>send({kind,id});
 function dispose(){if(closed)return;closed=true;clearInterval(timer);for(const s of streams.values())s.tcp.destroy();streams.clear();onClose?.();}
 function fail(){if(closed)return;try{socket.close(1008,'relay protocol');}catch{}dispose();}
 function attach(id,tcp){
  const s={tcp,pending:false,received:false,ended:false};streams.set(id,s);
  tcp.on('data',bytes=>{
   if(closed||!streams.has(id))return;
   tcp.pause();if(s.pending||bytes.length>CHUNK)return fail();s.pending=true;
   const frame=Buffer.allocUnsafe(4+bytes.length);frame.writeUInt32BE(id);bytes.copy(frame,4);
   try{socket.send(frame);}catch{fail();}
  });
  tcp.on('end',()=>control('end',id));
  tcp.on('error',()=>{control('close',id);streams.delete(id);tcp.destroy();});
  tcp.on('close',()=>{if(streams.delete(id))control('close',id);});
  return s;
 }
 listen('message',(event,binary)=>{
  if(closed)return;
  const value=isNode?event:event.data;
  const isBinary=isNode?binary:typeof value!=='string';lastSeen=Date.now();
  if(isBinary){
   const bytes=Buffer.from(value);if(bytes.length<=4||bytes.length>CHUNK+4)return fail();
   const id=bytes.readUInt32BE(0),s=streams.get(id);if(!s)return; // cancellation can cross an already-sent frame
   if(s.received||s.ended)return fail();s.received=true;
   s.tcp.write(bytes.subarray(4),()=>{if(!streams.has(id))return;s.received=false;control('ack',id);});return;
  }
  if(Buffer.byteLength(value)>512)return fail();let msg;
  try{msg=JSON.parse(String(value));}catch{return fail();}
  if(!msg||Object.keys(msg).sort().join(',')!=='id,kind'||!Number.isSafeInteger(msg.id)||msg.id<0||msg.id>0xffffffff)return fail();
  if(msg.kind==='ping'&&msg.id===0){control('pong',0);return;}
  if(msg.kind==='pong'&&msg.id===0)return;
  if(msg.id===0)return fail();
  if(msg.kind==='open'){
   if(initiator||streams.has(msg.id)||streams.size>=MAX_STREAMS)return fail();
   const tcp=net.connect({host:'127.0.0.1',port:target,allowHalfOpen:true,highWaterMark:CHUNK});
   attach(msg.id,tcp);return;
  }
  const s=streams.get(msg.id);if(!s)return;
  if(msg.kind==='ack'){if(!s.pending)return fail();s.pending=false;s.tcp.resume();}
  else if(msg.kind==='end'){if(s.ended)return fail();s.ended=true;s.tcp.end();}
  else if(msg.kind==='close'){streams.delete(msg.id);s.tcp.destroy();}
  else fail();
 });
 listen('close',dispose);listen('error',fail);
 const timer=setInterval(()=>{if(Date.now()-lastSeen>45000)return fail();control('ping',0);},15000);timer.unref();
 return {
  open(tcp){if(closed||streams.size>=MAX_STREAMS||nextId>0xffffffff){tcp.destroy();return;}const id=nextId++;tcp.pause();attach(id,tcp);control('open',id);tcp.resume();},
  close(){try{socket.close(1001,'relay stopped');}catch{}dispose();},
 };
}
module.exports={channel};
