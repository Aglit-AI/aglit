import { createHash, createPublicKey } from 'node:crypto';
/** Roster must be the current account Personal enrollment, never discovery. */
export function trustedSshFingerprint(deviceId: string,
  computers: readonly { deviceId: string; publicKey: string }[]) {
  const peers = computers.filter(peer => peer.deviceId === deviceId);
  if (peers.length !== 1) throw Error('SSH target is not an enrolled Personal device');
  const key = createPublicKey(peers[0].publicKey);
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
    throw Error('SSH target enrolled identity is invalid');
  return createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
}
