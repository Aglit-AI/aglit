import { recordNativeMemoryPublication, recordNativeMemoryRetrieval } from './nativeComputerDiagnostics';
import { guestClaimIds, readGuestComputerClaim, readProviderHomeClaim } from './nativeGuestAdmission';
import { throwIfMobileAborted } from '../utils/mobileAbort';
import { createRuntimeApiClient, RuntimeApiEndpoint } from '@aglit-ai/types';
import { sha256 } from '@noble/hashes/sha256';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { AppState } from 'react-native';
import { createCodexNativeMemoryBackend, type CodexMemoryOwnerSnapshot,
  type CodexMemoryPeer, type CodexMemorySearchMatch } from '@aglit-ai/runtime-api/provider/codex-memory-backend';
import { performVerifiedMobileDeviceRequest, type NativeDeviceAssetContext } from '../utils/verifiedMobileDeviceRequest';
import { mobileDeviceIdentityStorageKey, readMobileIdentityPinState, subscribeMobileIdentityPinChanges } from '../utils/mobileDeviceIdentity';
import { scopedMobileStorageKey } from '../config/mobileStorageKeys';
import { API_BASE_URL } from '../config/mobileRuntimeConfig';
import { isOwnedPersonalEmployee, type MobileEmployee } from './personalTeamTasks';

const hex=(bytes:Uint8Array)=>Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
const hash=(text:string)=>hex(sha256(text));
const denied=()=>Error('Original native memory account required');
const issuer=()=>new URL(API_BASE_URL).origin;
type Binding={version:1;ownerId:string;issuer:string;namespace:string;clientKeyHash:string;enabled?:boolean};
type NativeSnapshot={complete:true;documents:{path:string;content:string}[]};
const key=(namespace:string)=>scopedMobileStorageKey('native-codex-memory-owner-'+namespace);
const byteLength=(text:string)=>{
  if(typeof TextEncoder==='function')return new TextEncoder().encode(text).length;
  let bytes=0;
  for(let index=0;index<text.length;index++){
    const unit=text.charCodeAt(index);
    if(unit<0x80)bytes++;
    else if(unit<0x800)bytes+=2;
    else if(unit>=0xd800&&unit<=0xdbff&&index+1<text.length&&
      text.charCodeAt(index+1)>=0xdc00&&text.charCodeAt(index+1)<=0xdfff){bytes+=4;index++;}
    else bytes+=3; // UTF-8 U+FFFD for each unpaired surrogate, like TextEncoder.
  }
  return bytes;
};

type MemoryPhase='snapshot'|'session'|'before-pin'|'network'|'after-pin'|'authority'|'final-authority';
type MemoryFailure='none'|'owner'|'session'|'transport'|'http'|'authentication'|'invalid'|'aborted'|'deadline'|'other';
type MemoryMeasure=<T>(phase:MemoryPhase,action:()=>Promise<T>)=>Promise<T>;

/** These methods are native-shell capabilities, never advertised model tools or
 * WebView APIs. Only Personal computers receive queries or derived snapshots. */
export function createMobileCodexMemories(getContext:()=>NativeDeviceAssetContext,
  roster:()=>MobileEmployee[],ensureSession:(deviceId:string,signal?:AbortSignal,interactive?:boolean,forceRefresh?:boolean)=>Promise<void>) {
  const members=()=>roster().filter(isOwnedPersonalEmployee).filter(row=>getContext().deviceIds.includes(row.id)).slice(0,64);
  const newPublication=()=>({version:1 as const,stage:'binding' as 'binding'|'disabled'|'heads'|'snapshot'|'validate'|'publish'|'complete'|'failed',
    failure:'none' as 'none'|'binding'|'session'|'transport'|'head_shape'|'snapshot'|'document_shape'|'byte_count'|'publish'|'aborted'|'other',
    requestFailure:'none' as 'none'|'scope_changed'|'invalid_target'|'session'|'http'|'fetch'|'response'|'aborted'|'other',
    enabled:'unknown' as 'unknown'|'enabled'|'disabled',textEncoderAvailable:typeof TextEncoder==='function',
    rosterCount:Math.min(10000,roster().length),ownedPeerCount:Math.min(64,roster().filter(isOwnedPersonalEmployee).length),
    authorizedPeerCount:members().length,headsAttempted:0,headsSucceeded:0,headsFailed:0,
    publishAttempted:0,publishSucceeded:0,publishFailed:0,publishSkipped:0,snapshotDocuments:0,snapshotBytes:0,
    lastHttpStatus:null as number|null,at:Date.now()});
  let publication:ReturnType<typeof newPublication>|undefined;
  const report=(value:Partial<ReturnType<typeof newPublication>>)=>{
    if(!publication)return;Object.assign(publication,value,{at:Date.now()});recordNativeMemoryPublication({...publication});
  };
  const httpStatus=(error:unknown):number|null=>{
    const value=error&&typeof error==='object'?error as {status?:unknown;statusCode?:unknown;message?:unknown}:{};
    const code=value.status??value.statusCode;
    if(typeof code==='number'&&Number.isSafeInteger(code)&&code>=100&&code<=599)return code;
    const match=typeof value.message==='string'?value.message.match(/(?:HTTP|status)\s*[:=]?\s*([1-5]\d{2})\b/i):null;
    return match?Number(match[1]):null;
  };
  const sharingDisabled=()=>Object.assign(Error('Native memory publishing is disabled'),{code:'NATIVE_MEMORY_SHARING_DISABLED'});
  const isDisabled=(error:unknown)=>!!error&&typeof error==='object'&&'code'in error&&error.code==='NATIVE_MEMORY_SHARING_DISABLED';
  const capture=()=>{
    const context=getContext();
    if(!context.accountId||!context.signing.publicKeyBase64)throw denied();
    return {context,ownerId:context.accountId,issuer:issuer(),
      clientKeyHash:hash(context.signing.publicKeyBase64)};
  };
  const current=(original:ReturnType<typeof capture>)=>{
    const now=capture();
    if(now.ownerId!==original.ownerId||now.issuer!==original.issuer||
      now.clientKeyHash!==original.clientKeyHash||
      (now.context.accountScopeId??now.context.scopeId)!==(original.context.accountScopeId??original.context.scopeId)||
      now.context.signing!==original.context.signing||now.context.encryption!==original.context.encryption)throw denied();
  };
  const request=async(deviceId:string,operation:'backend'|'snapshot',body:unknown,signal:AbortSignal)=>{
    throwIfMobileAborted(signal);const original=capture();
    if(!members().some(row=>row.id===deviceId))throw denied();
    try {await ensureSession(deviceId,signal,false);}catch(error){
      if(operation==='snapshot')report({failure:'session',lastHttpStatus:httpStatus(error)});throw error;
    }
    current(original);throwIfMobileAborted(signal);
    const context=getContext(),client=createRuntimeApiClient({baseUrl:context.runtimeBaseUrl,context:'remote'});
    const endpoint=operation==='backend'?RuntimeApiEndpoint.CODEX_MEMORY_BACKEND:RuntimeApiEndpoint.PUBLISH_CODEX_MEMORY_SNAPSHOT;
    const address=new URL(client.url(endpoint,{}));address.searchParams.set('deviceId',deviceId);
    let result:Record<string,unknown>;
    const send=()=>performVerifiedMobileDeviceRequest(context.scopeId,deviceId,
      {method:'POST',path:address.href,body,timeoutMs:operation==='snapshot'&&(body as {operation?:string})?.operation==='publish'?12000:3000},
      ()=>({...getContext(),signal}));
    try {
      try { result=await send(); }
      catch(error) {
        // Refresh only the existing authenticated native session through its
        // signed resume handshake. A missing memory enrollment receipt must not
        // become a new grant, a pairing prompt, or an unbounded request loop.
        if (operation!=='snapshot'||(body as {operation?:unknown})?.operation!=='head'||
            !(error instanceof Error)||error.message!=='native_asset_read_failed_403') throw error;
        current(original);throwIfMobileAborted(signal);
        await ensureSession(deviceId,signal,false,true);
        current(original);throwIfMobileAborted(signal);
        if(!members().some(row=>row.id===deviceId))throw denied();
        result=await send();
      }
    }
    catch(error){
      if(operation==='snapshot'){
        const code=error instanceof Error?error.message:'';
        const failure=code==='verified_device_session_required'?'session':
          ['native_asset_scope_changed','invalid_device_request'].includes(code)?'binding':
          ['authenticated_asset_required','authenticated_device_response_required'].includes(code)?'head_shape':'transport';
        const requestFailure:ReturnType<typeof newPublication>['requestFailure']=
          /^native_asset_read_failed_[1-5]\d{2}$/.test(code)?'http':
          code==='native_device_read_transport_failed'?'fetch':
          code==='verified_device_session_required'?'session':
          code==='native_asset_scope_changed'?'scope_changed':
          code==='invalid_device_request'?'invalid_target':
          ['authenticated_asset_required','authenticated_device_response_required'].includes(code)?'response':
          code==='native_device_read_timed_out'?'aborted':'other';
        report({failure,requestFailure,lastHttpStatus:httpStatus(error)});
      }
      throw error;
    }
    current(original);
    if(!members().some(row=>row.id===deviceId))throw denied();
    return result;
  };
  // Pending reads only; every returned peer gets fresh physical reads before and after its request.
  const pinReads=new WeakMap<AbortSignal,Map<string,Promise<string|null>>>();
  const readPin=(ownerId:string,deviceId:string,signal:AbortSignal)=>{
    let reads=pinReads.get(signal);if(!reads){reads=new Map();pinReads.set(signal,reads);}
    const key=mobileDeviceIdentityStorageKey(ownerId,deviceId);let pending=reads.get(key);
    if(!pending){pending=SecureStore.getItemAsync(key);reads.set(key,pending);const selected=pending;
      const remove=()=>{if(reads!.get(key)===selected)reads!.delete(key);};void pending.then(remove,remove);}
    return pending;
  };
  const pinned=async(deviceId:string,signal:AbortSignal,prepare=true,measure:MemoryMeasure=async(_phase,action)=>action()):Promise<CodexMemoryPeer>=>{
    const original=capture();
    if(prepare)await measure('session',()=>ensureSession(deviceId,signal,false));
    current(original);throwIfMobileAborted(signal);
    const session=getContext().sessions[deviceId];
    const pin=await measure(prepare?'before-pin':'after-pin',()=>readPin(original.ownerId,deviceId,signal));
    current(original);throwIfMobileAborted(signal);
    const latest=getContext().sessions[deviceId];
    if(!pin||!/^[a-f0-9]{64}$/.test(pin)||!session||!latest||latest.verifiedAccountId!==original.ownerId||
      latest.verifiedIdentityFingerprint!==pin||session.verifiedAccountId!==original.ownerId||
      session.verifiedIdentityFingerprint!==pin||!members().some(row=>row.id===deviceId))throw denied();
    return {deviceId,identityFingerprint:pin};
  };
  type MemoryOrigin=ReturnType<typeof capture>&{pinRevision:number;encryptionKeyHash:string};
  const memoryCapture=():MemoryOrigin=>{
    const original=capture(),state=readMobileIdentityPinState();
    if(state.pendingWrites)throw denied();
    return {...original,pinRevision:state.revision,encryptionKeyHash:hash(original.context.encryption.publicKeyBase64??'')};
  };
  const memoryCurrent=(original:MemoryOrigin)=>{
    current(original);const state=readMobileIdentityPinState();
    if(state.pendingWrites||state.revision!==original.pinRevision||hash(getContext().encryption.publicKeyBase64??'')!==original.encryptionKeyHash)throw denied();
  };
  const origins=new WeakMap<CodexMemoryOwnerSnapshot,MemoryOrigin>();
  const nativeBackend=(measure:MemoryMeasure)=>{
    let snapshotSignal:AbortSignal|undefined;
    return createCodexNativeMemoryBackend({
    async snapshot(signal) {
      snapshotSignal=signal;return measure('snapshot',async()=>{
      throwIfMobileAborted(signal);const original=memoryCapture(),rows=members(),peers:CodexMemoryPeer[]=[];
      for(const row of rows){const session=getContext().sessions[row.id];
        if(session?.sessionToken&&session.serverPublicKey&&session.verifiedAccountId===original.ownerId&&
          typeof session.verifiedIdentityFingerprint==='string'&&/^[a-f0-9]{64}$/.test(session.verifiedIdentityFingerprint))
          peers.push({deviceId:row.id,identityFingerprint:session.verifiedIdentityFingerprint});
      }
      memoryCurrent(original);throwIfMobileAborted(signal);
      const result:CodexMemoryOwnerSnapshot={ownerId:original.ownerId,
        sessionId:original.context.accountScopeId??original.context.scopeId,peers,unavailablePeers:rows.length-peers.length};
      origins.set(result,original);return result;
      });
    },
    async assertCurrent(snapshot,signal) {
      return measure(signal===snapshotSignal?'authority':'final-authority',async()=>{
      const original=origins.get(snapshot);if(!original)throw denied();
      memoryCurrent(original);throwIfMobileAborted(signal);
      if(snapshot.peers.some(peer=>{const session=getContext().sessions[peer.deviceId];
        return !members().some(row=>row.id===peer.deviceId)||!session?.sessionToken||!session.serverPublicKey||
          session.verifiedAccountId!==original.ownerId||session.verifiedIdentityFingerprint!==peer.identityFingerprint;
      }))throw denied();
      });
    },
    async search(peer,query,signal) {
      if((await pinned(peer.deviceId,signal,true,measure)).identityFingerprint!==peer.identityFingerprint)throw denied();
      const result=await measure('network',()=>request(peer.deviceId,'backend',{version:1,operation:'search',query},signal));
      if((await pinned(peer.deviceId,signal,false,measure)).identityFingerprint!==peer.identityFingerprint)throw denied();
      if(!Array.isArray(result.matches)||typeof result.truncated!=='boolean')throw denied();
      return {matches:result.matches as CodexMemorySearchMatch[],truncated:result.truncated};
    },
    async read(peer,query,signal) {
      if((await pinned(peer.deviceId,signal,true,measure)).identityFingerprint!==peer.identityFingerprint)throw denied();
      const result=await measure('network',()=>request(peer.deviceId,'backend',{version:1,operation:'read',query},signal));
      if((await pinned(peer.deviceId,signal,false,measure)).identityFingerprint!==peer.identityFingerprint)throw denied();
      if(result.path!==query.path||typeof result.content!=='string'||
        !Number.isSafeInteger(result.start_line_number)||typeof result.truncated!=='boolean')throw denied();
      return result as {path:string;content:string;start_line_number:number;truncated:boolean};
    },
  });};
  const backend=async(tool:string,body:unknown,parentSignal:AbortSignal,diagnostic?:{origin:'native'|'settings';selectedBackend:boolean})=>{
    const started=Date.now(),controller=new AbortController();
    const phases:Partial<Record<MemoryPhase,{started:number;completed:number;failed:number;elapsedMs:number;maxMs:number;lastFailure:MemoryFailure;httpStatus:number|null}>>={};
    const classify=(error:unknown):MemoryFailure=>{
      const text=error instanceof Error?error.message:'';
      if(/account|owner|scope_changed/i.test(text))return 'owner';
      if(/verified_device_session_required|pairing|verification/i.test(text))return 'session';
      if(/native_asset_read_failed_[1-5][0-9]{2}$/.test(text))return 'http';
      if(/transport|fetch/i.test(text))return 'transport';
      if(/authenticated|signature/i.test(text))return 'authentication';
      if(/timed out|deadline|retrieval unavailable|authority unavailable/i.test(text))return 'deadline';
      if(/abort|cancel/i.test(text))return 'aborted';
      if(/invalid|schema/i.test(text))return 'invalid';return 'other';
    };
    const measure:MemoryMeasure=async(phase,action)=>{
      const row=phases[phase]??(phases[phase]={started:0,completed:0,failed:0,elapsedMs:0,maxMs:0,lastFailure:'none',httpStatus:null});
      row.started++;const begin=Date.now();
      try{const value=await action();row.completed++;return value;}
      catch(error){row.failed++;row.lastFailure=classify(error);const suffix=error instanceof Error?/_([1-5][0-9]{2})$/.exec(error.message):null;
        row.httpStatus=httpStatus(error)??(suffix?Number(suffix[1]):null);throw error;}
      finally{const elapsed=Date.now()-begin;row.elapsedMs+=elapsed;row.maxMs=Math.max(row.maxMs,elapsed);}
    };
    let result:Record<string,unknown>|undefined,failure:MemoryFailure='none',pinRevoked=false;
    const cancel=()=>controller.abort(),revoke=()=>{pinRevoked=true;cancel();};
    parentSignal.addEventListener('abort',cancel,{once:true});
    const unsubscribe=subscribeMobileIdentityPinChanges(revoke);
    try{
      const original=memoryCapture();
      if(parentSignal.aborted)cancel();memoryCurrent(original);throwIfMobileAborted(controller.signal);
      result=await nativeBackend(measure)(tool,body,controller.signal);
      memoryCurrent(original);throwIfMobileAborted(controller.signal);return result;
    }catch(error){failure=pinRevoked?'owner':parentSignal.aborted?'aborted':classify(error);throw error;}
    finally{unsubscribe();parentSignal.removeEventListener('abort',cancel);controller.abort();
      recordNativeMemoryRetrieval({origin:diagnostic?.origin??'other',selectedBackend:diagnostic?.selectedBackend??null,
        stage:failure==='none'?'complete':'failed',elapsedMs:Date.now()-started,failure,
        partial:typeof result?.partial==='boolean'?result.partial:null,matches:Array.isArray(result?.matches)?result.matches.length:null,phases});}
  };
  const homeIdentity=async(namespace:string,original:ReturnType<typeof capture>)=>{
    if(!/^[a-f0-9]{64}$/.test(namespace))throw denied();
    const ownerNamespace=hash(original.ownerId.trim().toLowerCase());current(original);
    const home=await readProviderHomeClaim(namespace);current(original);
    if(home&&(home.ownerNamespace!==ownerNamespace||home.issuer!==original.issuer))throw denied();
    if(namespace===ownerNamespace)return home?JSON.stringify(home):'native-account-home';
    if(!home)throw denied();
    const ids=await guestClaimIds();current(original);let admitted=false;
    for(const id of ids){const claim=await readGuestComputerClaim(id);current(original);
      if(claim?.providerNamespace===namespace&&claim.ownerNamespace===ownerNamespace&&
        claim.issuer===original.issuer&&claim.nonce===home.nonce)admitted=true;
    }
    if(!admitted)throw denied();return JSON.stringify(home);
  };
  const checkBinding=(binding:Binding,namespace:string,original:ReturnType<typeof capture>)=>{
    if(binding.version!==1||binding.namespace!==namespace||binding.ownerId!==original.ownerId||
      binding.issuer!==original.issuer||binding.clientKeyHash!==original.clientKeyHash||
      binding.enabled!==undefined&&typeof binding.enabled!=='boolean')throw denied();
  };
  const requireBinding=async(namespace:string)=>{
    const original=capture(),identity=await homeIdentity(namespace,original);
    const raw=await SecureStore.getItemAsync(key(namespace));current(original);
    let binding:Binding;
    if(raw){if(raw.length>2048)throw denied();binding=JSON.parse(raw) as Binding;checkBinding(binding,namespace,original);}
    else {
      // Default adoption is confined to an already admitted signed-in native
      // home. A guest or another account's/issuer's home cannot create this grant.
      binding={version:1,ownerId:original.ownerId,issuer:original.issuer,namespace,
        clientKeyHash:original.clientKeyHash,enabled:true};
      await SecureStore.setItemAsync(key(namespace),JSON.stringify(binding));current(original);
    }
    if(await homeIdentity(namespace,original)!==identity)throw denied();current(original);
    if(binding.enabled===false)throw sharingDisabled();return original;
  };
  const publishedEpochs=new Map<string,string>();
  let running:Promise<void>|undefined,lastAttempt=0,activeAbort:AbortController|undefined,publishingNamespace:string|undefined;
  const prepareSharingPreference=(namespace:string,enabled:boolean)=>{
    if(!/^[a-f0-9]{64}$/.test(namespace)||typeof enabled!=='boolean')throw denied();
    const original=capture();
    return async()=>{
      const identity=await homeIdentity(namespace,original),raw=await SecureStore.getItemAsync(key(namespace));current(original);
      if(raw){if(raw.length>2048)throw denied();checkBinding(JSON.parse(raw) as Binding,namespace,original);}
      if(!enabled&&publishingNamespace===namespace)activeAbort?.abort();
      const binding:Binding={version:1,ownerId:original.ownerId,issuer:original.issuer,namespace,
        clientKeyHash:original.clientKeyHash,enabled};
      await SecureStore.setItemAsync(key(namespace),JSON.stringify(binding));current(original);
      if(await homeIdentity(namespace,original)!==identity)throw denied();current(original);
    };
  };
  const publish=async(namespace:string,snapshot:()=>Promise<NativeSnapshot>,force=false)=>{
    if(running)return running;
    if(!force&&Date.now()-lastAttempt<60_000)return;
    lastAttempt=Date.now();publication=newPublication();report({stage:'binding'});
    running=(async()=>{
      let controller:AbortController|undefined,timer:ReturnType<typeof setTimeout>|undefined;
      try {
        const original=await requireBinding(namespace);report({enabled:'enabled',stage:'heads'});
        controller=new AbortController();const signal=controller.signal;
        activeAbort=controller;publishingNamespace=namespace;timer=setTimeout(()=>controller?.abort(),20000);
        const heads=await Promise.all(members().map(async peer=>{
          report({headsAttempted:(publication?.headsAttempted??0)+1});
          try {
            const value=await request(peer.id,'snapshot',{version:1,operation:'head',mini_source:namespace},signal);
            if(!(value.generation===null||typeof value.generation==='string')||
              !Number.isSafeInteger(value.source_version)||Number(value.source_version)<0||
              !(value.digest===null||typeof value.digest==='string'&&/^[a-f0-9]{64}$/.test(value.digest))){
              report({failure:'head_shape'});throw denied();
            }
            const session=getContext().sessions[peer.id];report({headsSucceeded:(publication?.headsSucceeded??0)+1});
            return {peer,head:value,epoch:hash(JSON.stringify([original.ownerId,original.issuer,
              original.clientKeyHash,session?.sessionId,session?.sessionToken]))};
          }catch{report({headsFailed:(publication?.headsFailed??0)+1});return null;}
        }));
        current(original);await requireBinding(namespace);throwIfMobileAborted(signal);
        const admitted=heads.filter((value):value is NonNullable<typeof value>=>value!==null);
        if(!admitted.length){report({stage:'complete'});return;}
        report({stage:'snapshot'});let value:NativeSnapshot;
        try{value=await snapshot();}catch(error){report({failure:'snapshot'});throw error;}
        current(original);throwIfMobileAborted(signal);report({stage:'validate'});
        if(value.complete!==true||!Array.isArray(value.documents)||value.documents.length>256){report({failure:'snapshot'});throw denied();}
        report({snapshotDocuments:value.documents.length});let total=0;const seen=new Set<string>();
        const docs=value.documents.map(doc=>{
          if(!doc||Object.keys(doc).sort().join(',')!=='content,path'||typeof doc.path!=='string'||typeof doc.content!=='string'||
            doc.path.length>1024||!/^(memories|memories_v2)\/.+\.md$/.test(doc.path)||doc.path.includes('\\')||
            doc.path.split('/').some(part=>!part||part==='.'||part==='..'||/[\x00-\x1f\x7f]/.test(part))||seen.has(doc.path)){
            report({failure:'document_shape'});throw denied();
          }
          seen.add(doc.path);let size:number;
          try{size=byteLength(doc.content);}catch(error){report({failure:'byte_count'});throw error;}
          total+=size;if(size>128*1024||total>2*1024*1024){report({failure:'document_shape'});throw denied();}return doc;
        }).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
        report({snapshotBytes:total,stage:'publish'});
        const digest=hash(JSON.stringify(docs.map(doc=>[doc.path,doc.content]))),generation=Crypto.randomUUID();
        await Promise.all(admitted.map(async({peer,head,epoch})=>{
          try {
            if(digest===head.digest&&publishedEpochs.get(peer.id)===epoch){report({publishSkipped:(publication?.publishSkipped??0)+1});return;}
            await requireBinding(namespace);current(original);throwIfMobileAborted(signal);
            report({publishAttempted:(publication?.publishAttempted??0)+1});
            await request(peer.id,'snapshot',{version:1,operation:'publish',mini_source:namespace,
              generation,base_generation:head.generation,source_version:Number(head.source_version)+1,
              complete:true,documents:docs,digest},signal);
            current(original);publishedEpochs.set(peer.id,epoch);report({publishSucceeded:(publication?.publishSucceeded??0)+1});
          }catch{report({publishFailed:(publication?.publishFailed??0)+1});}
        }));report({stage:'complete'});
      }catch(error){
        if(isDisabled(error))report({stage:'disabled',enabled:'disabled',failure:'none'});
        else report({stage:'failed',failure:controller?.signal.aborted?'aborted':publication?.failure==='none'?'binding':publication?.failure??'other'});
        throw error;
      }finally{if(timer)clearTimeout(timer);if(activeAbort===controller){activeAbort=undefined;publishingNamespace=undefined;}}
    })().finally(()=>{running=undefined;});return running;
  };
  const watch=(namespace:string,snapshot:()=>Promise<NativeSnapshot>,isCurrent:()=>boolean)=>{
    const original=capture();let stopped=false;
    const stop=()=>{if(stopped)return;stopped=true;clearInterval(timer);subscription.remove();activeAbort?.abort();};
    const alive=()=>{
      if(stopped)return false;
      try{current(original);if(isCurrent())return true;}catch{}
      stop();return false;
    };
    const attempt=()=>{
      if(!alive())return;
      if(AppState.currentState==='active')void publish(namespace,snapshot).catch(()=>{});
    };
    const timer=setInterval(attempt,60_000);
    const subscription=AppState.addEventListener('change',state=>{
      if(state==='active')attempt();else activeAbort?.abort();
    });
    attempt();return {stop,active:alive};
  };
  return {
    backend,
    /** Trusted native administration only; observation never adopts or publishes a home. */
    prepareObservation(namespace:string) {
      if(!/^[a-f0-9]{64}$/.test(namespace))throw denied();
      const original=capture();
      const identity=()=>homeIdentity(namespace,original);
      return async<T,>(read:()=>Promise<T>):Promise<T>=>{
        const before=await identity();current(original);
        const value=await read();current(original);
        if(await identity()!==before)throw denied();
        current(original);return value;
      };
    },
    /** Preferences are native administration only. Default enrollment still
     * requires the same verified original owner/issuer/home custody checks. */
    prepareSharingPreference,
    prepareAdoption(namespace:string) {return prepareSharingPreference(namespace,true);},
    publish,
    watch,
    async shared(namespace:string) {try{await requireBinding(namespace);return true;}catch{return false;}},
  };
}
