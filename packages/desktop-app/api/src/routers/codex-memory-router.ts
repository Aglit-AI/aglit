import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { createHash, createPublicKey } from 'node:crypto';
import { container } from 'tsyringe';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { getAuthenticatedRemoteChannel } from '../middleware/remote-channel-principal';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { currentModelOwner } from '../services/provider/user-model-connections';
import { dispatchCodexMemoryDeviceRequest } from '../services/provider/codex-memory-device-service';
import { readEnrolledAccountDevices, personalDeviceEnrollmentTeam } from '../services/remote/personal-device-enrollment';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { RemoteSessionService } from '../services/remote/remote-session-service';
import { isEnrolledNativeMemoryClient, type NativeMemoryEnrollmentFailure } from '../services/remote/native-memory-client-enrollment';
import { createNativeMemoryPublisherPrincipal } from '../services/remote/native-memory-publisher-principal';
import { dispatchCodexMemorySnapshot } from '../services/provider/codex-memory-snapshot-service';
import { validateModelOperation } from './model-connections-router';

type MemoryAdmissionStage='channel'|'schema'|'owner'|'live_session'|'roster'|'client_enrollment'|'publisher'|'dispatch'|'complete'|`client_${NativeMemoryEnrollmentFailure}`;
const admissionLog=new Map<MemoryAdmissionStage,number>();
const traceAdmission=(storage:FileStorageManager,stage:MemoryAdmissionStage,outcome:'denied'|'accepted')=>{
  const now=Date.now();if(now-(admissionLog.get(stage)??0)<10000)return;
  admissionLog.set(stage,now);
  // Closed stages only: never log sessions, identities, keys or request contents.
  console.warn(`[NativeMemoryAdmission] stage=${stage} outcome=${outcome}`);
  // Console sinks can suppress informational events. Keep one private, bounded
  // stage record so authentication failures can be diagnosed without payloads.
  try {
    const directory=path.join(storage.userDataPath,'logs'),stat=fs.lstatSync(directory);
    if(!stat.isDirectory()||stat.isSymbolicLink()||typeof process.getuid==='function'&&stat.uid!==process.getuid())return;
    const file=path.join(directory,'native-memory-admission-diagnostics-v1.json');
    if(fs.existsSync(file)){
      const saved=fs.lstatSync(file);
      if(!saved.isFile()||saved.isSymbolicLink()||saved.nlink!==1||typeof process.getuid==='function'&&saved.uid!==process.getuid())return;
    }
    const temporary=file+'.'+process.pid+'.'+now+'.tmp';
    fs.writeFileSync(temporary,JSON.stringify({version:1,pid:process.pid,stage,outcome,at:now}),{flag:'wx',mode:0o600});
    fs.renameSync(temporary,file);
  }catch{ /* Troubleshooting cannot change authentication or response delivery. */ }
};

/** Private native callback only: no MCP tool, database transfer or caller-selected root.
 * The parent middleware owns signed requests and the sole encrypted response writer. */
export function createCodexMemoryRouter(storage:FileStorageManager) {
  const router=Router({caseSensitive:true,strict:true});
  router.post(['/codex-memories','/codex-memory-snapshots'],(req,res)=>{
    const snapshot=req.path==='/codex-memory-snapshots';
    let stage:MemoryAdmissionStage='channel';
    const cancellation=new AbortController();
    const close=()=>{if(!res.writableEnded)cancellation.abort();};
    res.once('close',close);
    void(async()=>{
      const remote=req as RemoteAccessRequest & {decryptedBody?:unknown};
      const token=req.get('x-aglit-remote-session');
      if(getAuthenticatedRemoteChannel(req)?.kind!=='viewer'||!remote.encryptionKey||!remote.remoteSession||!remote.remoteUser?.email||!token)
        {traceAdmission(storage,stage,'denied');return res.status(403).json({error:'Encrypted enrolled account computer required'});}
      const body=remote.decryptedBody??req.body;
      if(Object.keys(req.query).some(key=>key!=='deviceId'))return res.status(400).json({error:'Invalid Codex memory query'});
      stage='schema';
      try {validateModelOperation(snapshot?'publishCodexMemorySnapshot':'codexMemoryBackend',body);}
      catch {return res.status(400).json({error:'Invalid Codex memory request'});}
      stage='owner';
      const owner=await currentModelOwner(storage);
      const assertCurrent=async()=>{
        cancellation.signal.throwIfAborted();
        stage='owner';
        const current=await currentModelOwner(storage);
        if(current.ownerId!==owner.ownerId||current.sessionId!==owner.sessionId||
          current.email.trim().toLowerCase()!==remote.remoteUser!.email.trim().toLowerCase())throw Error('Codex memory account changed');
        stage='live_session';
        const session=(await container.resolve(RemoteSessionService).validateSessionToken({userEmail:current.email,sessionToken:token})).session;
        if(!session?.signingPublicKey || session.sessionId!==remote.remoteSession!.sessionId ||
          session.signingPublicKey!==remote.remoteSession!.signingPublicKey ||
          session.encryptionPublicKey!==remote.remoteSession!.encryptionPublicKey)
          throw Error('Original encrypted native memory session required');
        const key=createPublicKey({key:Buffer.from(session.signingPublicKey,'base64'),format:'der',type:'spki'});
        const fingerprint=createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex');
        stage='roster';
        const devices=await readEnrolledAccountDevices(storage);
        const team=await personalDeviceEnrollmentTeam(storage,getLocalSessionDeviceId(),devices);
        if(!team)throw Error('Codex memory Personal enrollment unavailable');
        const nativeComputer=team.computers.some(computer=>devices.some(device=>device.deviceId===computer.deviceId&&device.publicKeyFingerprint===fingerprint));
        stage='client_enrollment';
        if(!nativeComputer&&!await isEnrolledNativeMemoryClient(storage,session,reason=>{stage=`client_${reason}`;}))
          throw Error('Codex memory sender is no longer an enrolled account client');
        cancellation.signal.throwIfAborted();
      };
      await assertCurrent();
      stage='publisher';
      const principal=snapshot?await createNativeMemoryPublisherPrincipal(storage,remote.remoteSession!,assertCurrent):undefined;
      stage='dispatch';
      const result=snapshot
        ? await dispatchCodexMemorySnapshot(storage,body,
          principal!,cancellation.signal)
        : await dispatchCodexMemoryDeviceRequest(storage,body,cancellation.signal);
      await assertCurrent();
      stage='complete';traceAdmission(storage,stage,'accepted');
      res.setHeader('Cache-Control','no-store');return res.json(result);
    })().catch((error:unknown)=>{
      traceAdmission(storage,stage,'denied');
      if(res.headersSent)res.destroy();
      else if(!res.destroyed) {
        const conflict=snapshot&&error&&typeof error==='object'&&
          'status' in error&&error.status===409&&'code' in error&&error.code==='snapshot_conflict';
        if(conflict)res.status(409).json({error:'Snapshot head changed',code:'snapshot_conflict'});
        else res.status(403).json({error:'Private Codex memory access unavailable'});
      }
    }).finally(()=>{cancellation.abort();res.off('close',close);});
  });
  return router;
}
