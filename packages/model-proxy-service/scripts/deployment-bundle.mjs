import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The server now imports sibling runtime modules. Shipping just server.js
// produces a release that cannot boot, even when the local build succeeds.
export function copyModelProxyRuntime(source, destination) {
  for (const file of ['server.js', 'glm-fallback.js']) {
    if (!existsSync(join(source, file))) throw new Error(`Missing built runtime module: ${file}`);
  }
  cpSync(source, destination, { recursive: true });
}

export function copyManagedDeviceRegistry(source, destination) {
  const entries = JSON.parse(readFileSync(source, 'utf8'));
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('Managed device registry must be a nonempty array');
  }
  const publicIdentities = entries.map(entry => {
    const deviceId = entry.deviceId?.trim();
    const publicKey = entry.deviceIdentity?.publicKey?.trim();
    if (!deviceId || !publicKey) throw new Error('Managed device registry identity is incomplete');
    return { deviceId, deviceIdentity: { publicKey } };
  });
  writeFileSync(destination, JSON.stringify(publicIdentities, null, 2) + '\n');
}
