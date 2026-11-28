import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseCustomerLocalDraft, recoverStoredCustomerLocalDraft } from '../../host-app/electron/customer-local-setup-storage';
import { readCustomerWindowsNativeOwner } from '../../host-app/electron/customer-windows-native';
import { ensureCustomerWindowsPrivateDirectory } from '../../host-app/electron/customer-windows-guest-custody';
import { isPrivateCustomerProfile } from '../../host-app/electron/customer-host-package';
import { parseCustomerHostComputerCatalog } from '../../host-setup-shared/src/contracts/customer-host-computers';
import type { CustomerControllerStorage } from './customer-controller-storage';
import type { CustomerLocalDraft } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import { windowsRecordStorage, type CustomerWindowsStorage } from '../../host-app/electron/customer-windows-record-storage';

/** Native Windows preferences only; no Aglit user, account authority or credentials. */
export function createCustomerWindowsSetupStorage(deps: {
  profile: string;
  assertRuntime(): void;
  protectedStorage: CustomerWindowsStorage;
}) {
  const storage = windowsRecordStorage(deps.protectedStorage);
  const directory = path.win32.join(deps.profile, 'customer-windows-setup-v1');
  const file = path.win32.join(directory, 'choices.dpapi');
  const catalogFile = path.win32.join(directory, 'computers.dpapi');
  let owner: { sid: string; hostBinding: string } | undefined;
  let saving = false;
  const live = async () => {
    deps.assertRuntime();
    if (process.platform !== 'win32' || !isPrivateCustomerProfile(deps.profile) || !storage.isAvailable())
      throw new Error('Private native Windows setup required');
    const facts = await readCustomerWindowsNativeOwner();
    if (owner && (owner.sid !== facts.sid || owner.hostBinding !== facts.hostBinding)) throw new Error('Original Windows user and computer required');
    owner ??= { sid: facts.sid, hostBinding: facts.hostBinding };
    await ensureCustomerWindowsPrivateDirectory(directory);
    return owner;
  };
  const readRecord = async (file: string, kind: string|readonly string[], keys: string): Promise<Record<string, unknown> | null> => {
    const scope = await live();
    let before: fs.Stats;
    try { before = await fs.promises.lstat(file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size < 1 || before.size > 256 * 1024 ||
        (await fs.promises.realpath(file)).toLowerCase() !== file.toLowerCase()) throw new Error('Private Windows setup file required');
    const handle = await fs.promises.open(file, 'r');
    let encrypted: Buffer | undefined;
    try {
      const stat = await handle.stat();
      if (stat.ino !== before.ino || stat.dev !== before.dev || stat.size !== before.size) throw new Error('Windows setup changed');
      encrypted = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < encrypted.length) {
        const result = await handle.read(encrypted, offset, encrypted.length - offset, offset);
        if (!result.bytesRead) throw new Error('Windows setup changed');
        offset += result.bytesRead;
      }
      const after = await handle.stat();
      const current = await fs.promises.lstat(file);
      if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs ||
          current.ino !== stat.ino || current.dev !== stat.dev) throw new Error('Windows setup changed');
      const value = JSON.parse(storage.decodeString(encrypted));
      if (!value || typeof value !== 'object' || Array.isArray(value) ||
          Object.keys(value).sort().join(',') !== keys || !(typeof kind==='string'?value.kind===kind:kind.includes(value.kind)) ||
          value.sid !== scope.sid || value.hostBinding !== scope.hostBinding) throw new Error('Native Windows setup owner changed');
      await live();
      return value;
    } finally { encrypted?.fill(0); await handle.close(); }
  };
  const readStatus = async (): Promise<ReturnType<typeof recoverStoredCustomerLocalDraft> | null> => {
    const value = await readRecord(file, ['customer-windows-setup-v1','customer-windows-setup-v2'], 'draft,hostBinding,kind,sid');
    return value ? value.kind==='customer-windows-setup-v2'?{draft:parseCustomerLocalDraft(value.draft),requiresSave:false}:recoverStoredCustomerLocalDraft(value.draft) : null;
  };
  const catalogAddress = (namespace: string, key: string) => {
    if (namespace !== 'customer-host-computers-v1' || key !== 'catalog') throw Error('Windows computer catalog record required');
  };
  const catalogStorage: CustomerControllerStorage = {
    async get<T>(namespace: string, key: string): Promise<T | null> {
      catalogAddress(namespace, key);
      const value = await readRecord(catalogFile, 'customer-windows-computer-catalog-v1', 'catalog,hostBinding,kind,sid');
      return value ? parseCustomerHostComputerCatalog(value.catalog) as T : null;
    },
    async put<T>(namespace: string, key: string, catalog: T): Promise<void> {
      catalogAddress(namespace, key);
      const parsed = parseCustomerHostComputerCatalog(catalog);
      if (saving) throw Error('Windows setup save is already pending');
      saving = true;
      let encrypted: Buffer | undefined, temporary: string | undefined;
      try {
        const scope = await live();
        await catalogStorage.get(namespace, key);
        encrypted = storage.encodeString(JSON.stringify({ kind: 'customer-windows-computer-catalog-v1', ...scope, catalog: parsed }));
        temporary = path.win32.join(directory, randomUUID() + '.partial');
        await fs.promises.writeFile(temporary, encrypted, { flag: 'wx' });
        await live(); await fs.promises.rename(temporary, catalogFile); temporary = undefined; await live();
      } finally { encrypted?.fill(0); if (temporary) await fs.promises.unlink(temporary).catch(() => {}); saving = false; }
    },
  };
  const read = async (): Promise<CustomerLocalDraft | null> => (await readStatus())?.draft ?? null;
  return {
    catalogStorage,
    async deleteChoices() {
      if(saving)throw Error('Finish saving setup first');
      await live(); await read();
      await fs.promises.rm(file,{force:true});
    },
    read,
    readStatus,
    async readReady() {
      const record = await readStatus();
      if (!record || record.requiresSave) throw new Error('Review and save your AI choices before finishing setup');
      return parseCustomerLocalDraft(record.draft);
    },
    async save(input: unknown) {
      const draft = parseCustomerLocalDraft(input);
      if (saving) throw new Error('Windows setup save is already pending');
      saving = true;
      let encrypted: Buffer | undefined;
      let temporary: string | undefined;
      try {
        const scope = await live();
        await read(); // Reject foreign/damaged preferences before replacement.
        encrypted = storage.encodeString(JSON.stringify({ kind: 'customer-windows-setup-v2', ...scope, draft }));
        temporary = path.win32.join(directory, randomUUID() + '.partial');
        await fs.promises.writeFile(temporary, encrypted, { flag: 'wx' });
        await live();
        await fs.promises.rename(temporary, file);
        temporary = undefined;
        await live();
        return { success: true };
      } finally {
        encrypted?.fill(0);
        if (temporary) await fs.promises.unlink(temporary).catch(() => {});
        saving = false;
      }
    },
  };
}
