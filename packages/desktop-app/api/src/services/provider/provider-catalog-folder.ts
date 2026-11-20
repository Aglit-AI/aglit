import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { projectCatalog } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import type { RuntimeApi } from '@aglit-ai/types';
import type { RegisteredModelEndpoint } from '@aglit-ai/runtime-api/node/providers/model-connection-store';
import { projectFolderName, readPrivateDriveRecord, writePrivateDriveRecord } from '../devices/aglit-project-drive.cjs';

// Only metadata from the authenticated peer channel enters this projection.
// A device key replacement or a new application login starts a separate projection.
export function providerCatalogFolder(profile: string, ownerId: string, sessionId: string, teamId?: string) {
  const digest = (parts: unknown) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  const root = path.join(profile, 'provider-accounts', 'v1', 'catalogs', digest([ownerId, sessionId, teamId ?? '']));
  const file = (endpoint: RegisteredModelEndpoint) =>
    path.join(root, digest([endpoint.device_id, endpoint.identity_fingerprint]), 'manifest');
  type Catalog = RuntimeApi.ModelEndpointCatalog;
  type Account = NonNullable<Catalog['accounts']>[number];
  type Entry = { folder: string; provider: string; id: string; digest: string };
  type Index = { catalog: Catalog; entries: Entry[] };
  const accountRoot = path.join(os.homedir(), 'aglit-ai', 'Provider Accounts');
  const manifest = (entry: Entry, endpoint: RegisteredModelEndpoint) => {
    if (entry.folder !== projectFolderName(entry.folder) || entry.provider !== projectFolderName(entry.provider) ||
        !/^[a-f0-9]{64}$/.test(entry.digest)) throw Error('Invalid provider account manifest location');
    // Separate Dev, Staging, signed-in owners and independently enrolled sources.
    const replica = digest([profile, ownerId, sessionId, teamId ?? '', endpoint.device_id, endpoint.identity_fingerprint, entry.id]);
    return path.join(accountRoot, entry.provider, entry.folder, 'devices', replica, 'manifest.json');
  };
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
      const value = await readPrivateDriveRecord(file(endpoint)) as Index | Catalog | null;
      if (!value) return undefined;
      if ('object' in value) return projectCatalog(value);
      const accounts = await Promise.all(value.entries.map(async entry => {
        const account = await readPrivateDriveRecord(manifest(entry, endpoint)) as Account | null;
        if (!account || digest(account) !== entry.digest) throw Error('Provider account manifest changed');
        return account;
      }));
      return projectCatalog({ ...value.catalog, accounts });
    },
    async write(endpoint: RegisteredModelEndpoint, catalog: RuntimeApi.ModelEndpointCatalog) {
      const { accounts, ...metadata } = projectCatalog(catalog);
      if (!accounts) return writePrivateDriveRecord(file(endpoint), metadata);
      const entries = await Promise.all(accounts.map(async account => {
        const key = digest([ownerId, account.account_key ?? endpoint.device_id, account.account_key ?? account.id]);
        const entry = {
          id: account.id,
          provider: projectFolderName(account.models[0]?.provider || 'Custom'),
          folder: projectFolderName(account.name).slice(0, 72) + ' (' + key.slice(0, 16) + ')',
          digest: digest(account),
        };
        await writePrivateDriveRecord(manifest(entry, endpoint), account);
        return entry;
      }));
      await writePrivateDriveRecord(file(endpoint), { catalog: metadata, entries });
    },
  };
}
