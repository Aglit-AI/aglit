import {matchRoute,RUNTIME_API_ROUTE_DEFS,privateAssetRequest} from '@aglit-ai/types';
import type {CustomerHostChatReadScope,CustomerHostChatReadReceipt,CustomerHostMediaReadScope} from '../../../host-setup-shared/src/contracts/customer-host-sdk';

import type {CustomerHostRequest as NativeRequest,CustomerHostResponse as NativeResponse,CustomerHostStreamEvent as StreamEvent,CustomerHostVoiceQuery,CustomerHostVoiceEvent,CustomerHostVoiceFrame,CustomerHostConnectionState} from '../../../host-setup-shared/src/contracts/customer-host-sdk';
type HostBridge={environment?:'development'|'canary'|'production';supportsChatRead?():boolean;chatReadScope?():CustomerHostChatReadScope|null;mediaReadScope?():CustomerHostMediaReadScope|null;onMediaReadInvalidated?(listener:()=>void):()=>void;onChatReadInvalidated?(listener:()=>void):()=>void;openVoice?(query:CustomerHostVoiceQuery,listener:(event:CustomerHostVoiceEvent)=>void):Promise<{send(frame:CustomerHostVoiceFrame):Promise<void>;close():void}>;getConnectionState():Promise<CustomerHostConnectionState>;connect?():Promise<void>;request(input:NativeRequest):Promise<NativeResponse>;openStream(input:NativeRequest,listener:(event:StreamEvent)=>void):Promise<()=>void>};
// A bridge's request schema is fixed for the lifetime of its preload.
const legacyEmployeeParam = new WeakSet<HostBridge>();

function legacyPathParams(request: NativeRequest): NativeRequest {
 const {employeeId, ...params} = request.pathParams;
 return {...request, pathParams: {...params, agentId: employeeId}};
}

// The Store v1 WebRTC routes name their employee query and body fields agentId.
function legacyHostRequest(request: NativeRequest): NativeRequest {
 const result = Object.prototype.hasOwnProperty.call(request.pathParams, 'employeeId') ? legacyPathParams(request) : request;
 if (!configuredLocalAgent || !legacyRtcEmployeeQuery.has(result.operationId)) return result;
 const {employeeId, ...query} = result.query;
 const body = result.body;
 let nativeBody = body;
 if (legacyRtcEmployeeBody.has(result.operationId) && body && typeof body === 'object' && !Array.isArray(body)) {
  const {employeeId: selected, ...fields} = body as Record<string, unknown>;
  if (selected === configuredLocalAgent && !Object.prototype.hasOwnProperty.call(fields, 'agentId')) nativeBody = {...fields, agentId: selected};
 }
 return {...result, query: employeeId === configuredLocalAgent && !Object.prototype.hasOwnProperty.call(query, 'agentId')
  ? {...query, agentId: employeeId} : result.query, ...(nativeBody === undefined ? {} : {body: nativeBody})};
}

const legacyRtcEmployeeBody = new Set(['connectRemoteDesktopWebRtcHost', 'createRemoteDesktopWebRtcSession',
 'setRemoteDesktopWebRtcOffer', 'setRemoteDesktopWebRtcAnswer', 'addRemoteDesktopWebRtcIceCandidate']);
const legacyRtcEmployeeQuery = new Set([...legacyRtcEmployeeBody, 'listRemoteDesktopWebRtcSessions',
 'getRegisteredDeviceWebRtcVideo', 'getRegisteredDeviceWebRtcFrame', 'getRemoteDesktopWebRtcClipboard',
 'getRemoteDesktopWebRtcEvents', 'getRemoteDesktopWebRtcSession', 'deleteRemoteDesktopWebRtcSession']);

async function requestHost(bridge: HostBridge, request: NativeRequest, signal?: AbortSignal): Promise<NativeResponse> {
 try {
  return await bridge.request(request);
 } catch (error) {
  // Only the initial read can negotiate the v1 parameter name. The native
  // validator reports this mismatch before dispatching anything to the guest.
  if (request.operationId !== 'getAgent' || !Object.prototype.hasOwnProperty.call(request.pathParams, 'employeeId') ||
      signal?.aborted || !String(error).endsWith('Exact operation parameters required')) throw error;
  const result = await bridge.request(legacyPathParams(request));
  if (result.status === 200) legacyEmployeeParam.add(bridge);
  return result;
 }
}

let localView=false;
let configuredLocalAgent:string|null=null;
let observedBridge:HostBridge|null=null;
let unsubscribeChat:(()=>void)|undefined;
let mediaBridge:HostBridge|null=null;
let unsubscribeMedia:(()=>void)|undefined;
const chatResponses=new WeakMap<Response,CustomerHostChatReadReceipt>();
export const customerHostChatReceipt=(response:Response)=>chatResponses.get(response)??null;
function observeChatBridge(bridge:HostBridge){
 if(observedBridge!==bridge){unsubscribeChat?.();observedBridge=bridge;unsubscribeChat=bridge.onChatReadInvalidated!(()=>{transportGeneration++;for(const listener of transportListeners){try{listener();}catch{/* Native invalidation must reach all presentation observers. */}}});}
}
/** Feature intent only, distinct from a qualified receipt scope. */
export function customerHostChatReadAvailable():boolean{
 try{const bridge=customerHostBridge();if(!isCustomerHostGuestView()||!bridge?.supportsChatRead||!bridge.chatReadScope||!bridge.onChatReadInvalidated)return false;
  observeChatBridge(bridge);return bridge.supportsChatRead()===true;
 }catch{return false;}
}
export function customerHostChatReadScope():CustomerHostChatReadScope|null{
 try{const bridge=customerHostBridge();if(!customerHostChatReadAvailable()||!bridge?.chatReadScope)return null;
  const scope=bridge.chatReadScope();return scope?.kind==='customer-host'&&typeof scope.namespace==='string'&&scope.namespace.length>0&&Number.isSafeInteger(scope.epoch)&&scope.epoch>=0?scope:null;
 }catch{return null;}
}
/** Main-owned presentation partition only; decoded media retains its own RTC authority. */
export function customerHostMediaReadScope():CustomerHostMediaReadScope|null{
 try{
  const bridge=customerHostBridge();
  if(!isCustomerHostGuestView()||!bridge?.mediaReadScope||!bridge.onMediaReadInvalidated)return null;
  if(mediaBridge!==bridge){unsubscribeMedia?.();mediaBridge=bridge;unsubscribeMedia=bridge.onMediaReadInvalidated(()=>{
   transportGeneration++;for(const listener of transportListeners){try{listener();}catch{/* All presentation observers must see revocation. */}}
  });}
  const scope=bridge.mediaReadScope();
  return scope&&Object.keys(scope).sort().join(',')==='epoch,kind,namespace'&&scope.kind==='customer-host-media'&&
   typeof scope.namespace==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(scope.namespace)&&
   Number.isSafeInteger(scope.epoch)&&scope.epoch>=0?scope:null;
 }catch{return null;}
}
let transportGeneration=0;
const transportListeners=new Set<()=>void>();
export const customerHostTransportGeneration=()=>transportGeneration;
export const subscribeCustomerHostTransport=(listener:()=>void)=>{transportListeners.add(listener);return()=>{transportListeners.delete(listener);};};
const setLocalView=(next:boolean)=>{if(!next)configuredLocalAgent=null;if(next===localView)return;localView=next;transportGeneration++;for(const listener of transportListeners){try{listener();}catch{/* Presentation observers cannot interrupt transport selection. */}}};
/** Presentation/transport selection only. Native main and guest SDK authenticate every operation. */
export const isCustomerHostGuestView=()=>localView&&Boolean(customerHostBridge());
/** Routing hint from the original guest response; never an authorization grant. */
export const customerHostConfiguredEmployeeId=()=>isCustomerHostGuestView()?configuredLocalAgent:null;
/** Compare native presentation scope only after the original guest authenticated the read. */
export function customerHostChatDeviceMatches(expected:string|null|undefined,observed:string|null|undefined,employeeId:string|null|undefined):boolean{
 if(!observed||observed===expected)return true;
 // Local Electron reads already pass the native owner boundary. Their UI agent alias
 // is a presentation scope, while persisted history carries the computer identity.
 const nativeInvoke=typeof window!=='undefined'&&typeof (window as {electronAPI?:{invoke?:unknown}}).electronAPI?.invoke==='function';
 if(nativeInvoke&&employeeId&&(!expected||expected===`agent:${employeeId}`))return true;
 return isCustomerHostGuestView()&&configuredLocalAgent!==null&&employeeId===configuredLocalAgent&&expected===`agent:${configuredLocalAgent}`&&/^[a-f0-9]{16}$/.test(observed);
}
export function customerHostBridge():HostBridge|null {
 const bridge=typeof window!=='undefined'?(window as unknown as {electronAPI?:{customerHost?:HostBridge}}).electronAPI?.customerHost:null;
 return bridge&&['getConnectionState','request','openStream'].every(key=>typeof bridge[key as keyof HostBridge]==='function')?bridge:null;
}
export async function readCustomerHostConnectionState():Promise<CustomerHostConnectionState['state']>{
 const bridge=customerHostBridge();if(!bridge){setLocalView(false);return 'unavailable';}const state=await bridge.getConnectionState();
 if(!state||Object.keys(state).sort().join(',')!=='state,version'||state.version!==1||!['setup','ready','unavailable','disconnected'].includes(state.state)){setLocalView(false);throw Error('Native mini computer state unavailable');}
 setLocalView(state.state==='ready');return state.state;
}
export async function enterCustomerHostGuestView():Promise<boolean>{return await readCustomerHostConnectionState()==='ready';}
export function leaveCustomerHostGuestView(){setLocalView(false);}
function operation(method:string,path:string,body:unknown):NativeRequest {
 ({method,path,body}=privateAssetRequest(method.toUpperCase(),path,body));
 const target=new URL(path,'http://native-guest.invalid');
 if(!path.startsWith('/')||target.origin!=='http://native-guest.invalid'||target.hash||path.length>32768)throw Error('Scoped native runtime operation required');
 // Shared media resolves references against the remote shell's API prefix. Native
 // requests still dispatch the canonical schema operation through the original guest.
 const pathname=target.pathname.replace(/^\/(?:remote-access\/)?api\//,'/');
 const matched=matchRoute(method.toUpperCase(),pathname);
 if(!matched||!(RUNTIME_API_ROUTE_DEFS[matched.operationId].localSdkAlternative===true||RUNTIME_API_ROUTE_DEFS[matched.operationId].security.includes('localSdk')))throw Error('Native SDK operation unavailable');
 // The employee selector uses a presentation-only ID for this original guest.
 // Keep real/foreign device selectors and duplicate queries for native scope validation.
 if(configuredLocalAgent&&target.searchParams.getAll('deviceId').length===1&&target.searchParams.get('deviceId')===`agent:${configuredLocalAgent}`)target.searchParams.delete('deviceId');
 // Terminal controls put the same presentation selector in their typed body.
 // Real/foreign selectors and the original agent/chat binding remain unchanged.
 if(configuredLocalAgent&&['sendTerminalInputPublic','resizeTerminalSessionPublic'].includes(matched.operationId)&&
   body&&typeof body==='object'&&!Array.isArray(body)&&(body as Record<string,unknown>).deviceId===`agent:${configuredLocalAgent}`){
  const {deviceId:_presentationDevice,...nativeBody}=body as Record<string,unknown>;body=nativeBody;
 }
 const query:Record<string,string|string[]>={};for(const key of new Set(target.searchParams.keys())){const values=target.searchParams.getAll(key);query[key]=values.length===1?values[0]:values;}
 return{version:1,operationId:matched.operationId,pathParams:matched.params,query,...(body===undefined?{}:{body})};
}
/** Selected browser bytes only. Use the schema's equivalent JSON camera-frame input;
 * no native file paths, arbitrary multipart headers or filesystem grants cross IPC.
 */
async function normalizeFormBody(request:NativeRequest,body:unknown):Promise<NativeRequest>{
 if(!(typeof FormData!=='undefined'&&body instanceof FormData))return request;
 if(request.operationId!=='uploadRemoteCameraFrame')throw Error('This upload is unavailable in the mini computer. Camera frames are the only admitted form upload.');
 const fields:Record<string,unknown>={};let total=0;
 for(const [name,value]of body.entries()){
  if(!['streamId','frame','timestamp','width','height'].includes(name)||Object.prototype.hasOwnProperty.call(fields,name))throw Error('Closed camera frame upload required');
  if(name==='frame'){
   if(typeof value==='string'||!['image/jpeg','image/png','image/webp'].includes(value.type)||value.size<1||value.size>524288)throw Error('Camera frame must be an image of at most 512 KB');
   const bytes=new Uint8Array(await value.arrayBuffer());total+=bytes.byteLength;
   let binary='';for(let offset=0;offset<bytes.length;offset+=16384)binary+=String.fromCharCode(...bytes.subarray(offset,offset+16384));
   fields.frame=btoa(binary);bytes.fill(0);
  }else{
   if(typeof value!=='string'||value.length>1024)throw Error('Bounded camera field required');
   total+=value.length;
   if(name==='streamId'){if(!value||/[\u0000-\u001f\u007f]/.test(value))throw Error('Camera stream required');fields[name]=value;}
   else{if(!/^\d{1,16}$/.test(value)||!Number.isSafeInteger(Number(value)))throw Error('Integer camera metadata required');fields[name]=Number(value);}
  }
 }
 if(total>530432||typeof fields.frame!=='string'||typeof fields.streamId!=='string')throw Error('Complete bounded camera frame required');
 return {...request,body:fields};
}
function responseHeaders(value:Record<string,string>):Headers {
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.entries(value).some(([key,v])=>!['content-type','cache-control'].includes(key.toLowerCase())||typeof v!=='string'||v.length>1024||/[\r\n]/.test(v)))throw Error('Closed native response headers required');
 return new Headers(value);
}
function bytes(value:string,maximum:number):Uint8Array {
 if(typeof value!=='string'||value.length>Math.ceil(maximum/3)*4||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))throw Error('Bounded native response required');
 const raw=atob(value);if(raw.length>maximum)throw Error('Native response budget exceeded');return Uint8Array.from(raw,c=>c.charCodeAt(0));
}
export async function customerHostResponse(method:string,path:string,body:unknown,options:{signal?:AbortSignal;stream?:boolean;protectedChatRead?:boolean}={}):Promise<Response>{
 const bridge=customerHostBridge();if(!isCustomerHostGuestView()||!bridge)throw Error('Original native mini computer unavailable');
 if(options.signal?.aborted)throw new DOMException('Cancelled','AbortError');const canonical=await normalizeFormBody(operation(method,path,typeof FormData!=='undefined'&&body instanceof FormData?undefined:body),body);
 const request=legacyEmployeeParam.has(bridge)?legacyHostRequest(canonical):canonical;
 if(options.protectedChatRead&&(method.toUpperCase()!=='GET'||request.operationId!=='getChat'||options.stream))throw Error('Protected native getChat required');
 if(!options.stream){const protectedRead=options.protectedChatRead&&customerHostChatReadAvailable();
  const result=await requestHost(bridge,protectedRead?{...request,chatRead:true}:request,options.signal);if(options.signal?.aborted)throw new DOMException('Cancelled','AbortError');
  if(!result||Object.keys(result).sort().join(',')!==(result.chatReadReceipt?'bodyBase64,chatReadReceipt,headers,status':'bodyBase64,headers,status')||!Number.isInteger(result.status)||result.status<200||result.status>599)throw Error('Native runtime response unavailable');
  const response=new Response([204,205,304].includes(result.status)?null:bytes(result.bodyBase64,8*1024*1024).buffer as ArrayBuffer,{status:result.status,headers:responseHeaders(result.headers)});
  if(result.chatReadReceipt){if(!options.protectedChatRead||!response.ok)throw Error('Unexpected native chat receipt');chatResponses.set(response,result.chatReadReceipt);}
  return response;
 }
 let controller:ReadableStreamDefaultController<Uint8Array>,unsubscribe:(()=>void)|undefined,ended=false,opened=false;
 let resolve!:(response:Response)=>void,reject!:(error:Error)=>void;
 const response=new Promise<Response>((ok,fail)=>{resolve=ok;reject=fail;});
 const stop=(error?:Error)=>{if(ended)return;ended=true;clearTimeout(timer);options.signal?.removeEventListener('abort',abort);unsubscribe?.();if(error){controller.error(error);if(!opened)reject(error);}else{controller.close();if(!opened)reject(Error('Native stream ended before opening'));}};
 const abort=()=>stop(new DOMException('Cancelled','AbortError'));
 const readable=new ReadableStream<Uint8Array>({start(value){controller=value;},cancel(){stop(new DOMException('Cancelled','AbortError'));}},{highWaterMark:256*1024,size:value=>value.byteLength});
 const timer=setTimeout(()=>stop(Error('Native stream unavailable')),30000);
 options.signal?.addEventListener('abort',abort,{once:true});
 void bridge.openStream(request,event=>{if(ended)return;try{
  if(event.type==='open'){if(opened||!Number.isInteger(event.status)||event.status<200||event.status>599)throw Error();opened=true;clearTimeout(timer);resolve(new Response(readable,{status:event.status,headers:responseHeaders(event.headers)}));}
  else if(event.type==='data'){if(!opened||(controller.desiredSize??0)<=0)throw Error();controller.enqueue(bytes(event.bytesBase64,65536));}
  else if(event.type==='end')stop();else stop(Error('Native stream interrupted'));
 }catch{stop(Error('Native stream response rejected'));}}).then(close=>{unsubscribe=close;if(ended)close();}).catch(()=>stop(Error('Native stream unavailable')));
 return response;
}

/** Routing hint read from the authorized guest response, never an authorization grant. */
export async function customerHostConfiguredAgent():Promise<string>{
 const response=await customerHostResponse('GET','/agents',undefined);
 if(!response.ok)throw Error('Mini computer agent is unavailable');
 const data=await response.json() as {agents?:Array<{id?:unknown}>};
 if(!Array.isArray(data.agents)||data.agents.length!==1||typeof data.agents[0]?.id!=='string'||!data.agents[0].id||data.agents[0].id.length>256)throw Error('One original mini computer agent is required');
 configuredLocalAgent=data.agents[0].id;
 return configuredLocalAgent;
}
