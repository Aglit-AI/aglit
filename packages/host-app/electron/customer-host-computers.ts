import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseCustomerHostComputerCatalog, parseCustomerHostComputerSelection } from '../../host-setup-shared/src/contracts/customer-host-computers';
import type { CustomerHostComputerOption } from '../../host-setup-shared/src/contracts/customer-host-computers';
import type { CustomerControllerStorage } from './customer-controller-storage';

export interface CustomerHostComputerContext {
  assertSelectionIdle?(): void | Promise<void>;
  describe(): Promise<Omit<CustomerHostComputerOption, 'id' | 'selected'>>;
  show(): Promise<void>;
  shutdown(): Promise<void>;
  dispose(): Promise<void>;
}

/** Each employee has an independent native context. Selection never stops another
 * context, changes its current-record pointer, or copies its profile. */
export function createCustomerHostComputers<T extends CustomerHostComputerContext>(deps: {
  profile: string; storage: CustomerControllerStorage; original: T;
  assertOwner(): Promise<void>;
  open(profile: string): Promise<T>;
  selected(context: T): void;
  privateDirectory?(directory: string, create: boolean): Promise<void>;
}) {
  const namespace = 'customer-host-computers-v1', contexts = new Map<string, T>([['original', deps.original]]);
  let selectedId = 'original', busy = false;
  const root = path.join(deps.profile, 'computers');
  const privateDirectory = async (directory: string, create = false) => {
    if (deps.privateDirectory) return deps.privateDirectory(directory, create);
    if (create) fs.mkdirSync(directory, { mode: 0o700 });
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) ||
        fs.realpathSync(directory) !== directory) throw Error('Original private computer profile required');
  };
  async function catalog(): Promise<string[]> {
    await deps.assertOwner();
    const value = await deps.storage.get<{ version: 1; ids: string[] }>(namespace, 'catalog');
    if (!value) return [];
    return parseCustomerHostComputerCatalog(value).ids;
  }
  async function resolve(id: string): Promise<T> {
    const ids = await catalog();
    if (id !== 'original' && !ids.includes(id)) throw Error('Original native computer required');
    const existing = contexts.get(id); if (existing) return existing;
    await privateDirectory(root); const profile = path.join(root, id); await privateDirectory(profile);
    const context = await deps.open(profile); contexts.set(id, context); return context;
  }
  async function selectContext(id: string, persist: boolean) {
    const context = await resolve(id);
    if (persist) await deps.storage.put(namespace, 'selection', { version: 1, id });
    await deps.assertOwner();selectedId = id;deps.selected(context);
    return context;
  }
  async function exclusive(action: () => Promise<void>) {
    if (busy) throw Error('Finish the current computer action first');
    busy = true; try { await deps.assertOwner(); await action(); } finally { busy = false; }
  }
  return {
    current: () => contexts.get(selectedId)!,
    restore: () => exclusive(async () => {
      const saved = await deps.storage.get<unknown>(namespace, 'selection');
      if (saved == null) return; // Existing installations keep their original default.
      const { id } = parseCustomerHostComputerSelection(saved);
      await contexts.get(selectedId)!.assertSelectionIdle?.();
      await selectContext(id, false);
    }),
    hasAdditionalComputers: () => contexts.size > 1,
    async list(): Promise<CustomerHostComputerOption[]> {
      const options = [];
      for (const id of ['original', ...await catalog()]) {
        const context = await resolve(id); options.push({ id, selected: id === selectedId, ...await context.describe() });
      }
      return options;
    },
    create: () => exclusive(async () => {
      await contexts.get(selectedId)!.assertSelectionIdle?.();
      const ids = await catalog();
      try { await privateDirectory(root); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        await privateDirectory(root, true);
      }
      const id = randomUUID(), profile = path.join(root, id); await privateDirectory(profile, true);
      // Persist before starting native setup. A failed/cancelled setup remains
      // recoverable as this employee; retry must never allocate over another.
      await deps.storage.put(namespace, 'catalog', { version: 1, ids: [...ids, id] });
      const context = await selectContext(id, true); await context.show();
    }),
    select: (id: string) => exclusive(async () => {
      await contexts.get(selectedId)!.assertSelectionIdle?.();
      const context = await selectContext(id, true); await context.show();
    }),
    shutdown: (id: string) => exclusive(async () => { await (await resolve(id)).shutdown(); }),
    async dispose() { for (const context of contexts.values()) if (context !== deps.original) await context.dispose(); },
  };
}
