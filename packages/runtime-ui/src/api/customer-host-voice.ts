import {customerHostBridge,customerHostConfiguredAgent,isCustomerHostGuestView} from './customer-host-transport';
import type {CustomerHostVoiceEvent,CustomerHostVoiceFrame,CustomerHostVoiceQuery} from '../../../host-setup-shared/src/contracts/customer-host-sdk';
type Lease={send(frame:CustomerHostVoiceFrame):Promise<void>;close():void};
const maximumFrame=262144,maximumQueue=1048576;
function encode(bytes:Uint8Array):string{let value='';for(let offset=0;offset<bytes.length;offset+=16384)value+=String.fromCharCode(...bytes.subarray(offset,offset+16384));return btoa(value);}
/** Standard browser socket surface backed by a fixed native guest capability.
 * It never receives a URL, HTTP headers, SDK key, OAuth account or proxy token.
 */
class NativeGuestVoiceSocket extends EventTarget implements WebSocket {
 readonly CONNECTING=0;readonly OPEN=1;readonly CLOSING=2;readonly CLOSED=3;
 readonly url='native-guest-voice:';readonly protocol='';readonly extensions='';
 binaryType:BinaryType='arraybuffer';readyState=0;bufferedAmount=0;
 onopen:((this:WebSocket,event:Event)=>unknown)|null=null;
 onerror:((this:WebSocket,event:Event)=>unknown)|null=null;
 onclose:((this:WebSocket,event:CloseEvent)=>unknown)|null=null;
 onmessage:((this:WebSocket,event:MessageEvent)=>unknown)|null=null;
 private employeeId:string|undefined;private lease:Lease|undefined;private opening:Promise<Lease>;private delivery:Promise<void>=Promise.resolve();
 constructor(query?:Omit<CustomerHostVoiceQuery,'employeeId'>){
  super();
  this.opening=(async()=>{
   const bridge=customerHostBridge();if(!isCustomerHostGuestView()||!bridge?.openVoice)throw Error('Native mini computer voice is unavailable');
   const employeeId=await customerHostConfiguredAgent();this.employeeId=employeeId;
   if(this.readyState===this.CLOSED)throw Error('Voice connection cancelled');
   const lease=await bridge.openVoice({employeeId,...query},event=>this.receive(event));
   this.lease=lease;if(this.readyState===this.CLOSED)lease.close();return lease;
  })();
  void this.opening.catch(()=>this.fail());
 }
 addEventListener<K extends keyof WebSocketEventMap>(type:K,listener:(this:WebSocket,event:WebSocketEventMap[K])=>unknown,options?:boolean|AddEventListenerOptions):void;
 addEventListener(type:string,listener:EventListenerOrEventListenerObject|null,options?:boolean|AddEventListenerOptions):void;
 addEventListener(type:string,listener:EventListenerOrEventListenerObject|null,options?:boolean|AddEventListenerOptions){super.addEventListener(type,listener,options);}
 removeEventListener<K extends keyof WebSocketEventMap>(type:K,listener:(this:WebSocket,event:WebSocketEventMap[K])=>unknown,options?:boolean|EventListenerOptions):void;
 removeEventListener(type:string,listener:EventListenerOrEventListenerObject|null,options?:boolean|EventListenerOptions):void;
 removeEventListener(type:string,listener:EventListenerOrEventListenerObject|null,options?:boolean|EventListenerOptions){super.removeEventListener(type,listener,options);}
 private emit(event:Event){
  this.dispatchEvent(event);
  if(event.type==='open')this.onopen?.call(this,event);
  else if(event.type==='error')this.onerror?.call(this,event);
  else if(event.type==='close')this.onclose?.call(this,event as CloseEvent);
  else if(event.type==='message')this.onmessage?.call(this,event as MessageEvent);
 }
 private receive(event:CustomerHostVoiceEvent){
  if(this.readyState===this.CLOSED)return;
  try{
   if(event.type==='open'){if(this.readyState!==this.CONNECTING)throw Error();this.readyState=this.OPEN;this.emit(new Event('open'));return;}
   if(event.type==='message'){
    if(this.readyState!==this.OPEN)throw Error();let data:string|Blob|ArrayBuffer;
    if('text'in event){if(typeof event.text!=='string'||new TextEncoder().encode(event.text).length>maximumFrame)throw Error();data=event.text;}
    else{const encoded=event.bytesBase64;if(typeof encoded!=='string'||encoded.length>349528||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))throw Error();const raw=atob(encoded);if(raw.length>maximumFrame)throw Error();const bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));data=this.binaryType==='blob'?new Blob([bytes]):bytes.buffer;}
    this.emit(new MessageEvent('message',{data}));return;
   }
   if(event.type==='close'){this.finish(event.code);return;}
   this.fail();
  }catch{this.fail();}
 }
 private finish(code=1000){if(this.readyState===this.CLOSED)return;this.readyState=this.CLOSED;this.lease?.close();this.emit(new CloseEvent('close',{code,wasClean:code===1000}));}
 private fail(){if(this.readyState===this.CLOSED)return;this.emit(new Event('error'));this.finish(1006);}
 close(_code?:number,_reason?:string){this.finish();}
 send(data:string|ArrayBufferLike|Blob|ArrayBufferView){
  if(this.readyState!==this.OPEN)throw new DOMException('Voice connection is not open','InvalidStateError');
  const size=typeof data==='string'?new TextEncoder().encode(data).length:data instanceof Blob?data.size:ArrayBuffer.isView(data)?data.byteLength:data.byteLength;
  if(size>maximumFrame||this.bufferedAmount+size>maximumQueue){this.fail();throw Error('Voice frame queue exceeded');}
  // Copy caller-owned binary bytes synchronously, matching WebSocket send custody.
  const captured=typeof data==='string'||data instanceof Blob?data:ArrayBuffer.isView(data)?new Uint8Array(data.buffer,data.byteOffset,data.byteLength).slice():new Uint8Array(data).slice();
  this.bufferedAmount+=size;
  this.delivery=this.delivery.then(async()=>{
   const lease=await this.opening;if(this.readyState!==this.OPEN)return;
   let text=typeof captured==='string'?captured:undefined;
   if(text!==undefined){
    const message=JSON.parse(text) as Record<string,unknown>;
    if(message?.type==='config'){
      if(!message.employeeId||message.employeeId==='root-agent')message.employeeId=this.employeeId;
      if(message.transcriptionOnly===true){delete message.sessionId;delete message.activeSessionId;delete message.activeEmployeeId;}
      text=JSON.stringify(message);
    }
   }
   const frame:CustomerHostVoiceFrame=typeof captured==='string'?{text:text!}:{bytesBase64:encode(captured instanceof Blob?new Uint8Array(await captured.arrayBuffer()):captured)};
   if(this.readyState===this.OPEN)await lease.send(frame);
  }).catch(()=>this.fail()).finally(()=>{this.bufferedAmount=Math.max(0,this.bufferedAmount-size);if(captured instanceof Uint8Array)captured.fill(0);});
 }
}
export const createCustomerHostVoiceSocket=(query?:Omit<CustomerHostVoiceQuery,'employeeId'>):WebSocket=>new NativeGuestVoiceSocket(query);
