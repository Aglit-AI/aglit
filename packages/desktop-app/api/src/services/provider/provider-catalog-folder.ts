import { createHash } from 'node:crypto';
import { readdir, realpath, rmdir, stat, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { projectCatalog } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import type { RuntimeApi } from '@aglit-ai/types';
import type { RegisteredModelEndpoint } from '@aglit-ai/runtime-api/node/providers/model-connection-store';
import { projectFolderName, readPrivateDriveRecord, writePrivateDriveRecord } from '../devices/aglit-project-drive.cjs';

// Folder services are recreated for individual requests. Serialize all writers to
// the same profile index, including the cleanup that follows its atomic commit.
const writes = new Map<string, Promise<void>>();
const reconciled = new Map<string, string>();

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
async function directories(parent: string) {
  try {
    if (await realpath(parent) !== parent) return [];
    const children = await readdir(parent, { withFileTypes: true });
    return children.filter(child => child.isDirectory()).map(child => path.join(parent, child.name));
  } catch (error) { if (missing(error)) return []; throw error; }
}

// Only metadata from the authenticated peer channel enters this projection.
// A device key replacement or a new application login starts a separate projection.
export function providerCatalogFolder(profile: string, ownerId: string, sessionId: string, teamId?: string,
  original?: { deviceId: string; changed(): Promise<void> }) {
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
  function entryFor(account: Account, endpoint: RegisteredModelEndpoint): Entry {
    const key = digest([ownerId, account.account_key ?? endpoint.device_id, account.account_key ?? account.id]);
    return {
      id: account.id,
      provider: projectFolderName(account.models[0]?.provider || 'Custom'),
      folder: projectFolderName(account.name).slice(0, 72) + ' (' + key.slice(0, 16) + ')',
      digest: digest(account),
    };
  }
  async function retire(endpoint: RegisteredModelEndpoint, entries: Entry[]) {
    const live = new Map(entries.map(entry => [entry.id, manifest(entry, endpoint)]));
    const paths = new Set(live.values());
    for (const provider of await directories(accountRoot)) {
      for (const account of await directories(provider)) {
        const devices = path.join(account, 'devices');
        for (const replica of await directories(devices)) {
          const candidate = path.join(replica, 'manifest.json');
          if (paths.has(candidate) || await realpath(replica).catch(() => '') !== replica) continue;
          // Older versions dropped retired entries from the index without removing
          // the file. Reconstruct its scope from the existing path and account ID.
          const record = await readPrivateDriveRecord(candidate).catch(() => null) as Account | null;
          if (typeof record?.id !== 'string' || !record.id.startsWith('local:')) continue;
          if (typeof record.name !== 'string' || !Array.isArray(record.models)) continue;
          const expected = manifest(entryFor(record, endpoint), endpoint);
          if (expected !== candidate) continue;
          const current = live.get(record.id);
          if (current) {
            const [active, old] = await Promise.all([stat(current), stat(candidate)]);
            if (active.dev === old.dev && active.ino === old.ino) continue;
          }
          await unlink(candidate).catch(error => { if (!missing(error)) throw error; });
          for (const dir of [replica, devices, account, provider]) {
            try { await rmdir(dir); }
            catch (error) {
              if (missing(error)) continue;
              if (['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) break;
              throw error;
            }
          }
        }
      }
    }
  }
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
      const index = file(endpoint);
      const previous = writes.get(index) ?? Promise.resolve();
      const pending = previous.catch(() => {}).then(async () => {
        const { accounts, ...metadata } = projectCatalog(catalog);
        const entries: Entry[] = [];
        for (const account of accounts ?? []) {
          const entry = entryFor(account, endpoint);
          await writePrivateDriveRecord(manifest(entry, endpoint), account);
          entries.push(entry);
        }
        const next = accounts ? { catalog: metadata, entries } : metadata;
        const notify = original?.deviceId === endpoint.device_id &&
          JSON.stringify(await readPrivateDriveRecord(index)) !== JSON.stringify(next);
        await writePrivateDriveRecord(index, next);
        if (notify) await original.changed();
        const layout = digest(entries.map(entry => [entry.id, entry.provider, entry.folder]));
        if (reconciled.get(index) !== layout) {
          await retire(endpoint, entries);
          if (reconciled.size >= 256) reconciled.clear();
          reconciled.set(index, layout);
        }
      });
      writes.set(index, pending);
      try { await pending; } catch (error) { reconciled.delete(index); throw error; } finally { if (writes.get(index) === pending) writes.delete(index); }
    },
  };
}
