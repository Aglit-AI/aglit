import { codexMemoryAccountOrigin } from './codex-global-memory-sharing';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { FileStorageManager } from '../core/file-storage-manager';
import { readEnrolledAccountDevices, personalDeviceEnrollmentTeam } from '../remote/personal-device-enrollment';
import { privateAccountDeviceChannel } from '../remote/private-account-device-channel';
import { currentModelOwner } from './user-model-connections';
import { requestPrivateDevice } from './remote-model-connection-client';
import { dispatchCodexMemoryDeviceRequest } from './codex-memory-device-service';
import type { CodexMemoryBackendAuthority, CodexMemoryOwnerSnapshot, CodexMemorySearchQuery, CodexMemoryReadQuery } from './codex-federated-memories';

/** Routing comes from the current Personal roster. Every call retains pinned keys,
 * account/session ownership and the existing enrollment-only encrypted channel. */
export function createCodexMemoryAccountAuthority(storage: FileStorageManager): CodexMemoryBackendAuthority {
  type Roster = Awaited<ReturnType<typeof readEnrolledAccountDevices>>;
  type Pending = { owner: string; abort: AbortController; promise: Promise<Roster>; subscribers: number; settled: boolean };
  let inFlight: Pending | undefined;
  const roster = async (owner: string, signal?: AbortSignal): Promise<Roster> => {
    signal?.throwIfAborted();
    let pending = inFlight;
    if (!pending || pending.owner !== owner || pending.abort.signal.aborted) {
      const abort = new AbortController();
      pending = { owner, abort, promise: readEnrolledAccountDevices(storage, abort.signal), subscribers: 0, settled: false };
      inFlight = pending;
      const entry = pending;
      const finished = () => { entry.settled = true; if (inFlight === entry) inFlight = undefined; };
      void entry.promise.then(finished, finished);
    }
    const entry = pending;
    entry.subscribers++;
    let cancel = () => {};
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => reject(Error('Codex memory inventory cancelled'));
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
    });
    try { return await Promise.race([entry.promise, cancelled]); }
    finally {
      signal?.removeEventListener('abort', cancel);
      entry.subscribers--;
      if (!entry.subscribers && !entry.settled) entry.abort.abort();
    }
  };
  const snapshot = async (signal?: AbortSignal): Promise<CodexMemoryOwnerSnapshot> => {
    signal?.throwIfAborted();
    const owner = await currentModelOwner(storage), own = getLocalSessionDeviceId();
    const devices = await roster(codexMemoryAccountOrigin() + ':' + owner.ownerId + ':' + (owner.sessionId ?? ''), signal);
    const team = await personalDeviceEnrollmentTeam(storage, own, devices);
    if (!team) throw Error('Enrolled Personal computer required for shared Codex memories');
    const admitted = new Set(team.computers.map(value => value.deviceId));
    const current = await currentModelOwner(storage);
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId) throw Error('Codex memory account changed');
    signal?.throwIfAborted();
    return {ownerId:codexMemoryAccountOrigin()+'#'+owner.ownerId,sessionId:owner.sessionId??null,peers:devices.filter(value => admitted.has(value.deviceId))
      .map(value => ({deviceId:value.deviceId,identityFingerprint:value.publicKeyFingerprint}))};
  };
  const assertCurrent = async (saved: CodexMemoryOwnerSnapshot, signal?: AbortSignal) => {
    const current = await snapshot(signal);
    if (current.ownerId !== saved.ownerId || current.sessionId !== saved.sessionId ||
        saved.peers.some(peer => !current.peers.some(value => value.deviceId === peer.deviceId && value.identityFingerprint === peer.identityFingerprint)))
      throw Error('Codex memory account or enrolled computer changed');
  };
  const request = async (peer: CodexMemoryOwnerSnapshot['peers'][number], operation:'search'|'read',
    query:CodexMemorySearchQuery|CodexMemoryReadQuery, signal?:AbortSignal) => {
    signal?.throwIfAborted();
    if(peer.deviceId===getLocalSessionDeviceId())return dispatchCodexMemoryDeviceRequest(storage,{version:1,operation,query},signal);
    const response = await requestPrivateDevice(privateAccountDeviceChannel(storage,
      {device_id:peer.deviceId,identity_fingerprint:peer.identityFingerprint}), 'codexMemoryBackend', {version:1,operation,query}, signal);
    if (!response.ok) {await response.body?.cancel();throw Error('Private Codex memory computer unavailable');}
    const reader=response.body?.getReader();if(!reader)throw Error('Missing private Codex memory result');
    const chunks:Uint8Array[]=[];let bytes=0;
    try {for(;;){signal?.throwIfAborted();const next=await reader.read();if(next.done)break;bytes+=next.value.byteLength;
      if(bytes>256*1024)throw Error('Private Codex memory result exceeds limit');chunks.push(next.value);}}
    finally {await reader.cancel().catch(()=>undefined);reader.releaseLock();}
    signal?.throwIfAborted();
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  };
  return {snapshot,assertCurrent,
    search:(peer,query,signal)=>request(peer,'search',query,signal),
    read:(peer,query,signal)=>request(peer,'read',query,signal)};
}
