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
import { mobileDeviceIdentityStorageKey } from '../utils/mobileDeviceIdentity';
import { scopedMobileStorageKey } from '../config/mobileStorageKeys';
import { API_BASE_URL } from '../config/mobileRuntimeConfig';
import { isOwnedPersonalEmployee, type MobileEmployee } from './personalTeamTasks';

const hex=(bytes:Uint8Array)=>Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
const hash=(text:string)=>hex(sha256(text));
const denied=()=>Error('Original native memory account required');
const issuer=()=>new URL(API_BASE_URL).origin;
type Binding={version:1;ownerId:string;issuer:string;namespace:string;clientKeyHash:string};
type NativeSnapshot={complete:true;documents:{path:string;content:string}[]};
const key=(namespace:string)=>scopedMobileStorageKey('native-codex-memory-owner-'+namespace);
const byteLength=(text:string)=>new TextEncoder().encode(text).length;

/** These methods are native-shell capabilities, never advertised model tools or
 * WebView APIs. Only Personal computers receive queries or derived snapshots. */
export function createMobileCodexMemories(getContext:()=>NativeDeviceAssetContext,
  roster:()=>MobileEmployee[],ensureSession:(deviceId:string,signal?:AbortSignal,interactive?:boolean)=>Promise<void>) {
  const members=()=>roster().filter(isOwnedPersonalEmployee).filter(row=>getContext().deviceIds.includes(row.id)).slice(0,64);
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
    await ensureSession(deviceId,signal,false);current(original);throwIfMobileAborted(signal);
    const context=getContext(),client=createRuntimeApiClient({baseUrl:context.runtimeBaseUrl,context:'remote'});
    const endpoint=operation==='backend'?RuntimeApiEndpoint.CODEX_MEMORY_BACKEND:RuntimeApiEndpoint.PUBLISH_CODEX_MEMORY_SNAPSHOT;
    const address=new URL(client.url(endpoint,{}));address.searchParams.set('deviceId',deviceId);
    const result=await performVerifiedMobileDeviceRequest(context.scopeId,deviceId,
      {method:'POST',path:address.href,body,timeoutMs:operation==='snapshot'&&(body as {operation?:string})?.operation==='publish'?12000:3000},
      ()=>({...getContext(),signal}));
    current(original);
    if(!members().some(row=>row.id===deviceId))throw denied();
    return result;
  };
  const pinned=async(deviceId:string,signal:AbortSignal,prepare=true):Promise<CodexMemoryPeer>=>{
    const original=capture();
    if(prepare)await ensureSession(deviceId,signal,false);
    current(original);throwIfMobileAborted(signal);
    const session=getContext().sessions[deviceId];
    const pin=await SecureStore.getItemAsync(mobileDeviceIdentityStorageKey(original.ownerId,deviceId));
    current(original);throwIfMobileAborted(signal);
    if(!pin||!/^[a-f0-9]{64}$/.test(pin)||(prepare&&(!session||session.verifiedAccountId!==original.ownerId||
      session.verifiedIdentityFingerprint!==pin))||!members().some(row=>row.id===deviceId))throw denied();
    return {deviceId,identityFingerprint:pin};
  };
  const origins=new WeakMap<CodexMemoryOwnerSnapshot,ReturnType<typeof capture>>();
  const backend=createCodexNativeMemoryBackend({
    async snapshot(signal) {
      const original=capture(),rows=members(),peers:CodexMemoryPeer[]=[];let next=0,unavailablePeers=0;
      await Promise.all(Array.from({length:Math.min(4,rows.length)},async()=>{
        while(next<rows.length&&!signal.aborted) {
          const row=rows[next++];try{peers.push(await pinned(row.id,signal,false));}catch{unavailablePeers++;}
        }
      }));
      current(original);throwIfMobileAborted(signal);
      const result:CodexMemoryOwnerSnapshot={ownerId:original.ownerId,
        sessionId:original.context.accountScopeId??original.context.scopeId,peers,
        unavailablePeers:unavailablePeers+rows.length-next};
      origins.set(result,original);return result;
    },
    async assertCurrent(snapshot,signal) {
      const original=origins.get(snapshot);if(!original)throw denied();
      current(original);throwIfMobileAborted(signal);
      await Promise.all(snapshot.peers.map(async peer=>{
        const pin=await SecureStore.getItemAsync(mobileDeviceIdentityStorageKey(original.ownerId,peer.deviceId));
        current(original);throwIfMobileAborted(signal);
        if(pin!==peer.identityFingerprint||!members().some(row=>row.id===peer.deviceId))throw denied();
      }));
    },
    async search(peer,query,signal) {
      if((await pinned(peer.deviceId,signal)).identityFingerprint!==peer.identityFingerprint)throw denied();
      const result=await request(peer.deviceId,'backend',{version:1,operation:'search',query},signal);
      if(!Array.isArray(result.matches)||typeof result.truncated!=='boolean')throw denied();
      return {matches:result.matches as CodexMemorySearchMatch[],truncated:result.truncated};
    },
    async read(peer,query,signal) {
      if((await pinned(peer.deviceId,signal)).identityFingerprint!==peer.identityFingerprint)throw denied();
      const result=await request(peer.deviceId,'backend',{version:1,operation:'read',query},signal);
      if(result.path!==query.path||typeof result.content!=='string'||
        !Number.isSafeInteger(result.start_line_number)||typeof result.truncated!=='boolean')throw denied();
      return result as {path:string;content:string;start_line_number:number;truncated:boolean};
    },
  });
  const requireBinding=async(namespace:string)=>{
    if(!/^[a-f0-9]{64}$/.test(namespace))throw denied();
    const original=capture(),raw=await SecureStore.getItemAsync(key(namespace));current(original);
    if(!raw||raw.length>2048)throw denied();
    const binding=JSON.parse(raw) as Binding;
    if(binding.version!==1||binding.namespace!==namespace||binding.ownerId!==original.ownerId||
      binding.issuer!==original.issuer||binding.clientKeyHash!==original.clientKeyHash)throw denied();
    return original;
  };
  const publishedEpochs=new Map<string,string>();
  let running:Promise<void>|undefined,lastAttempt=0,activeAbort:AbortController|undefined;
  const publish=async(namespace:string,snapshot:()=>Promise<NativeSnapshot>,force=false)=>{
    if(running)return running;
    if(!force&&Date.now()-lastAttempt<60_000)return;
    lastAttempt=Date.now();
    running=(async()=>{
      const original=await requireBinding(namespace),controller=new AbortController();
      activeAbort=controller;
      const timer=setTimeout(()=>controller.abort(),20000);
      try {
        // All bounded Personal peers get a head request immediately. A hung first
        // pair cannot prevent later computers from receiving the next snapshot.
        const heads=await Promise.all(members().map(async peer=>{
          try {
            const value=await request(peer.id,'snapshot',{version:1,operation:'head',mini_source:namespace},controller.signal);
            if(!(value.generation===null||typeof value.generation==='string')||
              !Number.isSafeInteger(value.source_version)||Number(value.source_version)<0||
              !(value.digest===null||typeof value.digest==='string'&&/^[a-f0-9]{64}$/.test(value.digest)))throw denied();
            const session=getContext().sessions[peer.id];
            return {peer,head:value,epoch:hash(JSON.stringify([original.ownerId,original.issuer,
              original.clientKeyHash,session?.sessionId,session?.sessionToken]))};
          } catch {return null;}
        }));
        current(original);await requireBinding(namespace);throwIfMobileAborted(controller.signal);
        const admitted=heads.filter((value):value is NonNullable<typeof value>=>value!==null);
        if(!admitted.length)return;
        // One genuine complete capture, after all remote heads. Never bump a
        // stale capture's version after a conflict; the next tick recaptures.
        const value=await snapshot();current(original);throwIfMobileAborted(controller.signal);
        if(value.complete!==true||!Array.isArray(value.documents)||value.documents.length>256)throw denied();
        let total=0;const seen=new Set<string>();
        const docs=value.documents.map(doc=>{
          if(!doc||Object.keys(doc).sort().join(',')!=='content,path'||
            typeof doc.path!=='string'||typeof doc.content!=='string'||doc.path.length>1024||
            !/^(memories|memories_v2)\/.+\.md$/.test(doc.path)||doc.path.includes('\\')||
            doc.path.split('/').some(part=>!part||part==='.'||part==='..'||/[\x00-\x1f\x7f]/.test(part))||
            seen.has(doc.path))throw denied();
          seen.add(doc.path);const size=byteLength(doc.content);total+=size;
          if(size>128*1024||total>2*1024*1024)throw denied();return doc;
        }).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
        const digest=hash(JSON.stringify(docs.map(doc=>[doc.path,doc.content]))),generation=Crypto.randomUUID();
        await Promise.all(admitted.map(async({peer,head,epoch})=>{
          try {
            if(digest===head.digest&&publishedEpochs.get(peer.id)===epoch)return;
            await requireBinding(namespace);current(original);throwIfMobileAborted(controller.signal);
            await request(peer.id,'snapshot',{version:1,operation:'publish',mini_source:namespace,
              generation,base_generation:head.generation,source_version:Number(head.source_version)+1,
              complete:true,documents:docs,digest},controller.signal);
            current(original);publishedEpochs.set(peer.id,epoch);
          } catch { /* Offline, revoked and conflicted peers retain their prior complete generation. */ }
        }));
      } finally {clearTimeout(timer);if(activeAbort===controller)activeAbort=undefined;}
    })().finally(()=>{running=undefined;});
    return running;
  };
  const watch=(namespace:string,snapshot:()=>Promise<NativeSnapshot>,isCurrent:()=>boolean)=>{
    const original=capture();let stopped=false;
    const stop=()=>{if(stopped)return;stopped=true;clearInterval(timer);subscription.remove();activeAbort?.abort();};
    const attempt=()=>{
      try{current(original);if(!isCurrent())throw denied();}
      catch{stop();return;}
      if(AppState.currentState==='active')void publish(namespace,snapshot).catch(()=>{});
    };
    const timer=setInterval(attempt,60_000);
    const subscription=AppState.addEventListener('change',state=>{
      if(state==='active')attempt();else activeAbort?.abort();
    });
    attempt();return {stop,active:()=>!stopped};
  };
  return {
    backend,
    /** Trusted native administration only; observation never adopts or publishes a home. */
    prepareObservation(namespace:string) {
      if(!/^[a-f0-9]{64}$/.test(namespace))throw denied();
      const original=capture(),ownerNamespace=hash(original.ownerId.trim().toLowerCase());
      const homeIdentity=async()=>{
        current(original);
        const home=await readProviderHomeClaim(namespace);current(original);
        if(home&&(home.ownerNamespace!==ownerNamespace||home.issuer!==original.issuer))throw denied();
        if(namespace===ownerNamespace)return home?JSON.stringify(home):'native-account-home';
        if(!home)throw denied();
        const ids=await guestClaimIds();current(original);
        let admitted=false;
        for(const id of ids){
          const claim=await readGuestComputerClaim(id);current(original);
          if(claim?.providerNamespace===namespace&&claim.ownerNamespace===ownerNamespace&&
            claim.issuer===original.issuer&&claim.nonce===home.nonce)admitted=true;
        }
        if(!admitted)throw denied();
        return JSON.stringify(home);
      };
      return async<T,>(read:()=>Promise<T>):Promise<T>=>{
        const before=await homeIdentity();current(original);
        const value=await read();current(original);
        if(await homeIdentity()!==before)throw denied();
        current(original);return value;
      };
    },
    /** Call only from explicit trusted native settings. Never from account restore,
     * a model tool, the WebView API, or discovery/search. Original custody persists. */
    prepareAdoption(namespace:string) {
      if(!/^[a-f0-9]{64}$/.test(namespace))throw denied();
      const original=capture();
      return async()=>{
        current(original);
        const existing=await SecureStore.getItemAsync(key(namespace));current(original);
        const binding:Binding={version:1,ownerId:original.ownerId,issuer:original.issuer,
          namespace,clientKeyHash:original.clientKeyHash};
        if(existing) {await requireBinding(namespace);current(original);return;}
        current(original);await SecureStore.setItemAsync(key(namespace),JSON.stringify(binding));current(original);
      };
    },
    publish,
    watch,
    async shared(namespace:string) {try{await requireBinding(namespace);return true;}catch{return false;}},
  };
}
