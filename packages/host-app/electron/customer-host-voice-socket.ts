import WebSocket, {type RawData} from 'ws';
import { customerHostOperation } from '../../desktop-app/store-controller/managed-viewer-route-policy';
import type { CustomerHostProductConnection } from './customer-host-sdk';

export type CustomerHostVoiceEvent={type:'open'}|{type:'message';text:string}|{type:'message';bytesBase64:string}|{type:'close';code:number}|{type:'error'};
const maximumFrame=262144,maximumTotal=67108864;
type Lease={socket:WebSocket;connection:CustomerHostProductConnection;received:number;sent:number;active:boolean;timer:ReturnType<typeof setInterval>;delivery:Promise<void>};
/** One fixed, schema-declared guest voice capability. No URL/header/SDK-token inputs. */
export function createCustomerHostVoiceSocket(deps:{connection:()=>Promise<CustomerHostProductConnection|null>;assertCurrent:()=>Promise<void>;send:(id:string,event:CustomerHostVoiceEvent)=>void}) {
  const sockets=new Map<string,Lease>(),opening=new Set<string>();let disposed=false,generation=0;
  const validId=(id:unknown):id is string=>typeof id==='string'&&/^[A-Za-z0-9-]{16,64}$/.test(id);
  const close=(id:string)=>{
    const lease=sockets.get(id);if(!lease)return;lease.active=false;sockets.delete(id);clearInterval(lease.timer);
    lease.socket.removeAllListeners('message');lease.socket.on('error',()=>undefined);lease.socket.terminate();
  };
  const current=async(lease:Lease)=>{
    if(disposed||!lease.active)throw new Error('Original voice connection unavailable');
    await deps.assertCurrent();const connection=await deps.connection();
    if(disposed||!lease.active||connection?.url!==lease.connection.url||connection.token!==lease.connection.token)throw new Error('Original voice connection changed');
  };
  const emit=async(id:string,lease:Lease,event:CustomerHostVoiceEvent)=>{await current(lease);if(sockets.get(id)===lease)deps.send(id,event);};
  const open=async(id:string,query:unknown)=>{
    if(disposed||!validId(id)||sockets.has(id)||opening.has(id)||sockets.size+opening.size>=4)throw new Error('Bounded original voice socket required');
    if(!query||typeof query!=='object'||Array.isArray(query)||!Object.hasOwn(query,'employeeId')||Object.keys(query).some(key=>!['employeeId','sessionId','clientInstanceId'].includes(key)))throw new Error('Closed voice query required');
    for(const value of Object.values(query))if(typeof value!=='string'||!/^[A-Za-z0-9._:-]{1,256}$/.test(value))throw new Error('Bounded voice scope required');
    const operation=customerHostOperation('connectVoiceWebSocket',{});
    if(operation.method!=='GET'||operation.path!=='/voice/ws')throw new Error('Authoritative voice operation required');
    const captured=generation;opening.add(id);
    try{
      await deps.assertCurrent();const connection=await deps.connection();await deps.assertCurrent();
      if(disposed||captured!==generation||!connection)throw new Error('Original voice connection unavailable');
      const url=new URL(connection.url);
      if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.pathname!=='/'||url.search||url.hash||url.username||url.password||!/^[a-f0-9]{64}$/.test(connection.token))throw new Error('Private native voice transport required');
      url.protocol='ws:';url.pathname=operation.path;
      for(const [key,value]of Object.entries(query))url.searchParams.set(key,value as string);
      const socket=new WebSocket(url,{headers:{'x-aglit-local-guest-token':connection.token},followRedirects:false,perMessageDeflate:false,maxPayload:maximumFrame,handshakeTimeout:15000});
      const lease:Lease={socket,connection,received:0,sent:0,active:true,timer:setInterval(()=>{void current(lease).catch(()=>close(id));},5000),delivery:Promise.resolve()};
      lease.timer.unref();sockets.set(id,lease);
      socket.on('error',()=>{void emit(id,lease,{type:'error'}).catch(()=>undefined).finally(()=>close(id));});
      socket.on('close',code=>{void lease.delivery.then(()=>emit(id,lease,{type:'close',code:Number.isInteger(code)&&code>=1000&&code<=4999?code:1006})).catch(()=>undefined).finally(()=>close(id));});
      socket.on('message',(data:RawData,binary:boolean)=>{
        const bytes=Buffer.isBuffer(data)?Buffer.from(data):data instanceof ArrayBuffer?Buffer.from(data.slice(0)):Buffer.concat(data.map(item=>Buffer.from(item)));
        lease.received+=bytes.length;
        if(bytes.length>maximumFrame||lease.received>maximumTotal){bytes.fill(0);close(id);return;}
        // Pause native reads while the original owner/connection is rechecked;
        // never accumulate an unbounded IPC delivery queue.
        socket.pause();
        lease.delivery=lease.delivery.then(async()=>{
          await emit(id,lease,binary?{type:'message',bytesBase64:bytes.toString('base64')}:{type:'message',text:bytes.toString('utf8')});
        }).then(()=>{bytes.fill(0);if(lease.active)socket.resume();}).catch(()=>{bytes.fill(0);close(id);});
      });
      await new Promise<void>((resolve,reject)=>{
        socket.once('open',()=>{void emit(id,lease,{type:'open'}).then(()=>resolve()).catch(()=>{close(id);reject(new Error('Original voice connection changed'));});});
        socket.once('error',()=>reject(new Error('Native voice connection unavailable')));
        socket.once('close',()=>reject(new Error('Native voice connection closed')));
      });
    }finally{opening.delete(id);}
  };
  const send=async(id:string,input:unknown)=>{
    if(!validId(id)||!input||typeof input!=='object'||Array.isArray(input))throw new Error('Closed native voice frame required');
    const fields=input as Record<string,unknown>,keys=Object.keys(fields);
    if(keys.length!==1||!['text','bytesBase64'].includes(keys[0]))throw new Error('Closed native voice frame required');
    let data:Buffer|string;
    if(keys[0]==='text'){if(typeof fields.text!=='string'||Buffer.byteLength(fields.text)>maximumFrame)throw new Error('Bounded voice text required');data=fields.text;}
    else{const encoded=fields.bytesBase64;if(typeof encoded!=='string'||encoded.length>349528||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))throw new Error('Bounded voice bytes required');data=Buffer.from(encoded,'base64');if(data.length>maximumFrame){data.fill(0);throw new Error('Bounded voice bytes required');}}
    try{
      const lease=sockets.get(id);if(!lease)throw new Error('Original native voice socket required');
      await current(lease);
      const bytes=Buffer.byteLength(data);lease.sent+=bytes;
      if(lease.socket.readyState!==WebSocket.OPEN||lease.socket.bufferedAmount+bytes>1048576||lease.sent>maximumTotal){close(id);throw new Error('Native voice backpressure exceeded');}
      await new Promise<void>((resolve,reject)=>lease.socket.send(data,{binary:Buffer.isBuffer(data)},error=>error?reject(new Error('Native voice send unavailable')):resolve()));
    }finally{if(Buffer.isBuffer(data))data.fill(0);}
  };
  const revoke=()=>{generation++;for(const id of sockets.keys())close(id);};
  return {open,send,close,revoke,busy:()=>sockets.size>0||opening.size>0,dispose:()=>{disposed=true;revoke();}};
}
