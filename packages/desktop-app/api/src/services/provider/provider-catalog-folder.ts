import { createHash } from 'node:crypto';
import path from 'node:path';
import { projectCatalog } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import type { RuntimeApi } from '@aglit-ai/types';
import type { RegisteredModelEndpoint } from '@aglit-ai/runtime-api/node/providers/model-connection-store';
import { readPrivateDriveRecord, writePrivateDriveRecord } from '../devices/aglit-project-drive.cjs';

// Only metadata from the authenticated peer channel enters this projection.
// A device key replacement or a new application login starts a separate projection.
export function providerCatalogFolder(profile: string, ownerId: string, sessionId: string, teamId?: string) {
  const digest = (parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  const root = path.join(profile, 'provider-accounts', 'v1', 'catalogs', digest([ownerId, sessionId, teamId ?? '']));
  const file = (endpoint: RegisteredModelEndpoint) =>
    path.join(root, digest([endpoint.device_id, endpoint.identity_fingerprint]), 'manifest');
  const roster = path.join(root, 'devices');
  return {
    async peers(): Promise<RegisteredModelEndpoint[]> {
      const rows = await readPrivateDriveRecord(roster);
      if (rows === null) return [];
      if (!Array.isArray(rows) || rows.length > 256 || rows.some(row => !row ||
        typeof row.device_id !== 'string' || !/^[a-zA-Z0-9._:-]{1,180}$/.test(row.device_id) ||
        row.id !== 'remote:' + row.device_id || typeof row.name !== 'string' ||
        !/^[a-f0-9]{64}$/.test(row.identity_fingerprint))) throw Error('Invalid provider device manifest');
      return rows.map(({ id, device_id, name, identity_fingerprint }) => ({ id, device_id, name, identity_fingerprint }));
    },
    writePeers(peers: RegisteredModelEndpoint[]) { return writePrivateDriveRecord(roster, peers); },
    async read(endpoint: RegisteredModelEndpoint) {
      const value = await readPrivateDriveRecord(file(endpoint)) as RuntimeApi.ModelEndpointCatalog | null;
      return value ? projectCatalog(value) : undefined;
    },
    async write(endpoint: RegisteredModelEndpoint, catalog: RuntimeApi.ModelEndpointCatalog) {
      await writePrivateDriveRecord(file(endpoint), catalog);
    },
  };
}
