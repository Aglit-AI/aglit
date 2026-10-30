import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
function load(relative, deps, names=[]){
 const source=stripTypeScriptTypes(readFileSync(new URL(relative,import.meta.url),'utf8'),{mode:'transform'})
   .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\s*/gm,'')
   .replace(/^export\s*\{[\s\S]*?\}\s*(?:from\s+['"][^'"]+['"])?;\s*/gm,'')
   .replace(/\bexport\s+(?=(?:async\s+)?(?:const|function|class))/g,'');
 return new Function(...Object.keys(deps),`${source}\nreturn {${names.join(',')}};`)(...Object.values(deps));
}
const policy=load('./remote-media-transport-policy.ts',{},['isProviderMediaFanoutEnabled','requireProviderMediaFanout','requireDirectWebRtcMedia','DIRECT_WEBRTC_REQUIRED']);
const helpers=load('../../src/components/chat/live-stream/useWebRtcLiveStreamViewerHelpers.ts',{
 ...policy,isDeviceScopedRemoteDesktopStream:()=>true,
},['shouldUseCloudflareRealtimeDesktopFanout','shouldUseCloudflareRealtimeInputTransport','isWebRtcViewerTransportAuthReady']);
test('remote media always selects direct peer transport and requires endpoint session readiness',()=>{
 for(const captureSpeakerAudio of [false,true])for(const viewerMicrophoneEnabled of [false,true]){
   assert.equal(helpers.shouldUseCloudflareRealtimeDesktopFanout({captureSpeakerAudio,viewerMicrophoneEnabled,deviceId:'device',streamId:'display-1',streamType:'desktop'}),false);
 }
 assert.equal(helpers.shouldUseCloudflareRealtimeInputTransport({controlPlaneEnabled:true}),false);
 assert.equal(helpers.isWebRtcViewerTransportAuthReady({canUseCloudflareRealtimePublicAuth:true,remoteRuntimeAuthReady:false}),false);
 assert.equal(helpers.isWebRtcViewerTransportAuthReady({canUseCloudflareRealtimePublicAuth:false,remoteRuntimeAuthReady:true}),true);
 policy.requireDirectWebRtcMedia({});
 assert.throws(()=>policy.requireDirectWebRtcMedia({fanout:{transport:'cloudflare-stream-whep',playbackUrl:'https://provider.invalid'}}),/Direct WebRTC/);
 assert.throws(()=>policy.requireDirectWebRtcMedia({fanoutOnly:true}),/Direct WebRTC/);
});
test('retired persistent startup rejects before capture, API calls, or publisher creation',async()=>{
 let effects=0;const effect=()=>{effects++;throw Error('side effect');};
 const persistent=load('../../src/components/chat/live-stream/persistentCloudflareRealtimePublisher.ts',{
 ...policy,CloudflareRealtimePublisher:class{constructor(){effect();}},createCloudflareRealtimeSessionApi:effect,createManagedDeviceCloudflareRealtimeInvoker:effect,
 },['startPersistentCloudflareRealtimePublisher','bootstrapPersistentCloudflareRealtimePublisher']);
 await assert.rejects(persistent.startPersistentCloudflareRealtimePublisher({capture:effect}),/Direct WebRTC/);
 await assert.rejects(persistent.bootstrapPersistentCloudflareRealtimePublisher({capture:effect,launch:{}}),/Direct WebRTC/);
 assert.equal(effects,0);
});
test('persistent lifecycle cannot spawn or restart the retired transport',async()=>{
 const {PersistentDesktopPublisherLifecycle}=load('../../electron/persistent-desktop-publisher-lifecycle.ts',{...policy,normalizePrimaryDesktopStreamId:value=>value},['PersistentDesktopPublisherLifecycle']);
 let spawned=0;const lifecycle=new PersistentDesktopPublisherLifecycle(async()=>{spawned++;throw Error('spawned');});
 await assert.rejects(lifecycle.reconcile({appPath:'/synthetic',fingerprint:'build'}),/Direct WebRTC/);
 await assert.rejects(lifecycle.orchestrate({}),/Direct WebRTC/);
 await lifecycle.recoverExitedProcess({isAlive:()=>false});
 assert.equal(spawned,0);
});
test('persistent renderer reports an explicit retirement without capture or polling',async()=>{
 let orchestrate;const status=[];let effects=0;const effect=()=>{effects++;throw Error('side effect');};
 const bridge={onOrchestrate:fn=>{orchestrate=fn;},onSuspend:()=>{},reportStatus:value=>status.push(value)};
 load('../../electron/persistent-desktop-publisher-renderer.ts',{
 ...policy,window:{persistentDesktopPublisher:bridge,setTimeout:effect,setInterval:effect},navigator:{mediaDevices:{getDisplayMedia:effect}},
 });
 orchestrate({sessionId:'session',viewerSessionId:'viewer'});await Promise.resolve();
 assert.deepEqual(status.map(s=>s.state),['booted','failed']);assert.match(status[1].message,/Direct WebRTC/);assert.equal(effects,0);
});
test('every provider SFU media/control endpoint returns retirement before authorization, tunnel or provider I/O',async()=>{
 let effects=0;const effect=()=>{effects++;throw Error('provider/network side effect');};
 const {createRemoteDesktopRealtimeHandlers}=load('../../../public-api/src/worker/remote-access/realtime-service.ts',{},['createRemoteDesktopRealtimeHandlers']);
 const deps=new Proxy({getRemoteEnv:()=>({}),generateNonce:()=>'nonce',parseAllowedOrigins:()=>[],applySecurityHeaders:()=>{},applyCorsHeaders:()=>{}},{get:(target,key)=>target[key]??effect});
 const handlers=createRemoteDesktopRealtimeHandlers(deps);
 for(const handler of Object.values(handlers)){
  const res=await handler({req:{header:()=>undefined},json:(body,status)=>new Response(JSON.stringify(body),{status})});
  assert.equal(res.status,410);assert.equal((await res.json()).code,'direct_webrtc_required');assert.equal(res.headers.get('cache-control'),'no-store');
 }
 assert.equal(effects,0);
});
