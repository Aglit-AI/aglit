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
import { isEnrolledNativeMemoryClient } from '../services/remote/native-memory-client-enrollment';
import { createNativeMemoryPublisherPrincipal } from '../services/remote/native-memory-publisher-principal';
import { dispatchCodexMemorySnapshot } from '../services/provider/codex-memory-snapshot-service';
import { validateModelOperation } from './model-connections-router';

/** Private native callback only: no MCP tool, database transfer or caller-selected root.
 * The parent middleware owns signed requests and the sole encrypted response writer. */
export function createCodexMemoryRouter(storage:FileStorageManager) {
  const router=Router({caseSensitive:true,strict:true});
  router.post(['/codex-memories','/codex-memory-snapshots'],(req,res)=>{
    const snapshot=req.path==='/codex-memory-snapshots';
    const cancellation=new AbortController();
    const close=()=>{if(!res.writableEnded)cancellation.abort();};
    res.once('close',close);
    void(async()=>{
      const remote=req as RemoteAccessRequest & {decryptedBody?:unknown};
      const token=req.get('x-aglit-remote-session');
      if(getAuthenticatedRemoteChannel(req)?.kind!=='viewer'||!remote.encryptionKey||!remote.remoteSession||!remote.remoteUser?.email||!token)
        return res.status(403).json({error:'Encrypted enrolled account computer required'});
      const body=remote.decryptedBody??req.body;
      if(Object.keys(req.query).some(key=>key!=='deviceId'))return res.status(400).json({error:'Invalid Codex memory query'});
      try {validateModelOperation(snapshot?'publishCodexMemorySnapshot':'codexMemoryBackend',body);}
      catch {return res.status(400).json({error:'Invalid Codex memory request'});}
      const owner=await currentModelOwner(storage);
      const assertCurrent=async()=>{
        cancellation.signal.throwIfAborted();
        const current=await currentModelOwner(storage);
        if(current.ownerId!==owner.ownerId||current.sessionId!==owner.sessionId||
          current.email.trim().toLowerCase()!==remote.remoteUser!.email.trim().toLowerCase())throw Error('Codex memory account changed');
        const session=(await container.resolve(RemoteSessionService).validateSessionToken({userEmail:current.email,sessionToken:token})).session;
        if(!session?.signingPublicKey || session.sessionId!==remote.remoteSession!.sessionId ||
          session.signingPublicKey!==remote.remoteSession!.signingPublicKey ||
          session.encryptionPublicKey!==remote.remoteSession!.encryptionPublicKey)
          throw Error('Original encrypted native memory session required');
        const key=createPublicKey({key:Buffer.from(session.signingPublicKey,'base64'),format:'der',type:'spki'});
        const fingerprint=createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex');
        const devices=await readEnrolledAccountDevices(storage);
        const team=await personalDeviceEnrollmentTeam(storage,getLocalSessionDeviceId(),devices);
        if(!team)throw Error('Codex memory Personal enrollment unavailable');
        const nativeComputer=team.computers.some(computer=>devices.some(device=>device.deviceId===computer.deviceId&&device.publicKeyFingerprint===fingerprint));
        if(!nativeComputer&&!await isEnrolledNativeMemoryClient(storage,session))
          throw Error('Codex memory sender is no longer an enrolled account client');
        cancellation.signal.throwIfAborted();
      };
      await assertCurrent();
      const result=snapshot
        ? await dispatchCodexMemorySnapshot(storage,body,
          await createNativeMemoryPublisherPrincipal(storage,remote.remoteSession!,assertCurrent),cancellation.signal)
        : await dispatchCodexMemoryDeviceRequest(storage,body,cancellation.signal);
      await assertCurrent();
      res.setHeader('Cache-Control','no-store');return res.json(result);
    })().catch((error:unknown)=>{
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
