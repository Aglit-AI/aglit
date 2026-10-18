import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePipelineCommand} from './pipeline-contract';
import {parseNativeDesktopQualification,matchingNativeDesktopPair,parseWindowsDesktopProfile,nativeDesktopAdmissionMatches,validNativeListenerPredecessor,recordNativeListenerPredecessor} from './pipeline-desktop-qualification';
import {PipelineRunnerSockets} from './pipeline-runner-sockets';
import {runnerCredentialDigest} from './pipeline-runner-auth';

const now=Date.now(),sha='a'.repeat(40),digest='b'.repeat(64),id='12345678-1234-1234-1234-123456789012';
const profile={configurationDigest:digest,publisherKeyId:'c'.repeat(64),physicalHardwareId:id,runtimeSid:'S-1-5-21-1778931381-4266543411-850914771-1001'};
const windows={version:2 as const,platform:'win' as const,producer:'managed-shell-v1' as const,jobId:id,source:sha,planDigest:digest,pid:123,birthDigest:digest,checkedAt:now,deviceId:'ecc0ab8810cb1ebf' as const,physicalHost:'allens-windows.tailnet.ts.net' as const,...profile};
const mac={version:1 as const,platform:'mac' as const,producer:'managed-shell-v1' as const,jobId:id,source:sha,configurationDigest:digest,planDigest:digest,pid:456,birthDigest:digest,checkedAt:now};
const command={action:'resource-release',requestId:'windows-admission',sha,flowId:'public-api',resourceId:'public-worker',channel:'production',listenerUpdateOnly:true,listenerPlatform:'win'};

test('Windows admission requires an explicit listener-only operator command',()=>{
 assert.equal((parsePipelineCommand(command) as any).listenerPlatform,'win');
 for(const bad of [{listenerUpdateOnly:false},{listenerUpdateOnly:undefined},{listenerPlatform:'mac'},{resourceId:'google-play'},{continueListenerJobId:'prior',expectedListenerUpdatedAt:1},{unknown:true}])assert.throws(()=>parsePipelineCommand({...command,...bad}));
 assert.equal((parsePipelineCommand({...command,listenerPlatform:undefined}) as any).listenerUpdateOnly,true);
});
test('closed Windows proof and publisher profile reject unknown, stale, mixed or incomplete pins',()=>{
 assert.deepEqual(parseNativeDesktopQualification(windows,now),windows);
 assert.deepEqual(parseNativeDesktopQualification(mac,now),mac);
 for(const bad of [{publisherKeyId:undefined},{publisherKeyId:'invalid'},{deviceId:'6274c588cc041450'},{physicalHost:'other.tailnet.ts.net'},{version:1},{pid:0},{runtimeSid:'Administrator'},{physicalHardwareId:'reachable'},{checkedAt:now+1},{checkedAt:now-150000},{unknown:true}])assert.throws(()=>parseNativeDesktopQualification({...windows,...bad},now));
 assert.throws(()=>parseNativeDesktopQualification({...mac,publisherKeyId:profile.publisherKeyId},now));
 assert.throws(()=>parseWindowsDesktopProfile({...profile,role:'administrator'}));
});
test('two channels must agree on the same immutable native publisher and original host profile',()=>{
 assert.equal(matchingNativeDesktopPair(windows,{...windows,pid:789,planDigest:'d'.repeat(64)}),true);
 for(const bad of [{jobId:'87654321-1234-1234-1234-123456789012'},{source:'d'.repeat(40)},{configurationDigest:'d'.repeat(64)},{publisherKeyId:'d'.repeat(64)},{runtimeSid:'S-1-5-21-1-2-3-4'},{physicalHardwareId:'87654321-1234-1234-1234-123456789012'}])assert.equal(matchingNativeDesktopPair(windows,{...windows,...bad}),false);
 assert.equal(matchingNativeDesktopPair(windows,mac),false);
});
test('Windows qualification requires the verified operator admission and exact per-kind process receipt',()=>{
 const stage={plan_digest:digest,ticket:id};
 const update={version:3,state:'verified',source:sha,deviceId:windows.deviceId,physicalHost:windows.physicalHost,profile,buildNewPid:123,buildBirthDigest:digest,newPid:789,newBirthDigest:'d'.repeat(64)};
 const job:any={listenerUpdateOnly:true,listenerPlatform:'win',sha,listenerUpdate:update};
 assert.equal(nativeDesktopAdmissionMatches(job,stage,windows,'builds',id),true);
 assert.equal(nativeDesktopAdmissionMatches(job,stage,{...windows,pid:789,birthDigest:'d'.repeat(64)},'commands',id),true);
 assert.equal(nativeDesktopAdmissionMatches(undefined,stage,windows,'builds',id),false);
 assert.equal(nativeDesktopAdmissionMatches(job,undefined,windows,'builds',id),false);
 assert.equal(nativeDesktopAdmissionMatches(job,stage,windows,'builds','87654321-1234-1234-1234-123456789012'),false);
 assert.equal(nativeDesktopAdmissionMatches(job,{...stage,plan_digest:'d'.repeat(64)},windows,'builds',id),false);
 assert.equal(nativeDesktopAdmissionMatches(job,stage,windows,'commands',id),false);
 for(const bad of [{state:'build-ready'},{profile:undefined},{profile:{...profile,publisherKeyId:'d'.repeat(64)}},{version:2},{deviceId:mac.jobId},{physicalHost:'other.host'},{buildNewPid:124},{buildBirthDigest:'d'.repeat(64)}])assert.equal(nativeDesktopAdmissionMatches({...job,listenerUpdate:{...update,...bad}},stage,windows,'builds',id),false);
 for(const bad of [{listenerUpdateOnly:false},{listenerPlatform:undefined},{sha:'d'.repeat(40)}])assert.equal(nativeDesktopAdmissionMatches({...job,...bad},stage,windows,'builds',id),false);
});
test('first command listener admission is explicit, Windows-only and cannot invent a predecessor',()=>{
 assert.equal(validNativeListenerPredecessor(3,'commands',null,true),true);
 assert.equal(validNativeListenerPredecessor(3,'build',123,undefined),true);
 assert.equal(validNativeListenerPredecessor(2,'commands',123,undefined),true);
 for(const [v,k,p,i] of [[2,'commands',null,true],[3,'build',null,true],[3,'commands',123,true],[3,'commands',null,undefined],[3,'commands',123,false],[3,'commands',0,undefined]])assert.equal(validNativeListenerPredecessor(v as number,k,p,i),false);
});
test('initial Windows command admission persists a null predecessor rather than PID zero',()=>{
 const update:any={version:3,state:'build-ready',source:sha,deviceId:windows.deviceId,physicalHost:windows.physicalHost,profile,oldPid:null,buildOldPid:123,buildNewPid:456};
 recordNativeListenerPredecessor(update,'commands',null,true);
 const persisted=JSON.parse(JSON.stringify({listenerUpdate:update}));
 assert.equal(persisted.listenerUpdate.oldPid,null);
 assert.equal(persisted.listenerUpdate.buildOldPid,123);
 recordNativeListenerPredecessor(update,'build',789,undefined);
 assert.equal(JSON.parse(JSON.stringify(update)).buildOldPid,789);
 assert.throws(()=>recordNativeListenerPredecessor({...update,version:2},'commands',null,true));
});
async function fixture(){
 const env={PIPELINE_BUILD_TOKEN:'build-private',PIPELINE_RUNNER_TOKEN:'command-private',PIPELINE_INGRESS_TOKEN:'ingress-private'};
 const sockets:any[]=[];const seen:any[]=[];let valid=true;
 const runner=new PipelineRunnerSockets({getWebSockets:()=>sockets} as any,env as any,(proof,channel,ticket)=>{seen.push({proof,channel,ticket});return valid;});
 async function socket(channel:string){
  let attachment:any={scope:channel==='builds'?'build-runner':'runner',channel,credential:await runnerCredentialDigest('Bearer '+(channel==='builds'?env.PIPELINE_BUILD_TOKEN:env.PIPELINE_RUNNER_TOKEN)),ingress:await runnerCredentialDigest(env.PIPELINE_INGRESS_TOKEN)};
  const s:any={readyState:1,deserializeAttachment:()=>attachment,serializeAttachment:(v:any)=>{attachment=v;},send:()=>{},close:()=>{s.readyState=3;}};sockets.push(s);return s;
 }
 async function qualify(socket:any,proof:any){await runner.message(socket,JSON.stringify({type:'native-desktop-qualification',proof,ticket:id}),async()=>Response.json({}));}
 return {runner,env,seen,socket,qualify,invalidate:()=>{valid=false;}};
}
test('authenticated sockets require both original Windows channels and current admission',async()=>{
 const f=await fixture(),build=await f.socket('builds');await f.qualify(build,windows);
 assert.equal(await f.runner.nativeWindowsQualified(),false);
 const commands=await f.socket('commands');await f.qualify(commands,{...windows,pid:789,planDigest:'d'.repeat(64)});
 assert.equal(await f.runner.nativeWindowsQualified(),true);
 assert.equal(await f.runner.nativeMacQualified(),false);
 assert.ok(f.seen.some(x=>x.ticket===id));
 f.invalidate();assert.equal(await f.runner.nativeWindowsQualified(),false);
});
test('credential rotation and expired or unsupported proofs cannot retain qualification',async()=>{
 const f=await fixture(),build=await f.socket('builds'),commands=await f.socket('commands');
 await f.qualify(build,windows);await f.qualify(commands,windows);
 f.env.PIPELINE_RUNNER_TOKEN='rotated';assert.equal(await f.runner.nativeWindowsQualified(),false);assert.equal(commands.readyState,3);
 const g=await fixture(),bad=await g.socket('builds');await g.qualify(bad,{...windows,checkedAt:now-150000});assert.equal(bad.readyState,3);
 const h=await fixture(),inventory=await h.socket('inventory');await h.qualify(inventory,windows);assert.equal(inventory.readyState,3);
});
test('existing Mac v1 pairs remain accepted independently of Windows admission',async()=>{
 const f=await fixture(),a=await f.socket('builds'),b=await f.socket('commands');await f.qualify(a,mac);await f.qualify(b,{...mac,pid:789});
 assert.equal(await f.runner.nativeMacQualified(),true);assert.equal(await f.runner.nativeWindowsQualified(),false);
 assert.equal(f.runner.matchesQualifiedMacBuild(mac),true);
});
