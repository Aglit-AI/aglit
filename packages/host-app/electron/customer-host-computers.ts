import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseCustomerHostComputerCatalog, parseCustomerHostComputerSelection } from '../../host-setup-shared/src/contracts/customer-host-computers';
import type { CustomerHostComputerOption } from '../../host-setup-shared/src/contracts/customer-host-computers';
import type { CustomerControllerStorage } from '../../desktop-app/electron/customer-controller-storage';

export interface CustomerHostComputerContext {
  assertSelectionIdle?(): void | Promise<void>;
  describe(): Promise<Omit<CustomerHostComputerOption, 'id' | 'selected'>>;
  show(): Promise<void>;
  delete?(): Promise<void>;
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
  edit?(context:T):Promise<void>;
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
  async function finishDeletions() {
    const pending = await deps.storage.get<unknown>(namespace, 'deletions');
    if (!pending) return;
    const ids = parseCustomerHostComputerCatalog(pending).ids;
    if (!ids.length) return;
    await deps.assertOwner(); await privateDirectory(root);
    for (const id of ids) {
      const profile = path.join(root, id);
      try { await privateDirectory(profile); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; continue; }
      await fs.promises.rm(profile, { recursive: true });
    }
    await deps.storage.put(namespace, 'catalog', { version: 1, ids: (await catalog()).filter(id => !ids.includes(id)) });
    await deps.storage.put(namespace, 'deletions', { version: 1, ids: [] });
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
      await finishDeletions();
      const saved = await deps.storage.get<unknown>(namespace, 'selection');
      if (saved == null) return; // Existing installations keep their original default.
      const { id } = parseCustomerHostComputerSelection(saved);
      await contexts.get(selectedId)!.assertSelectionIdle?.();
      await selectContext(id, false);
    }),
    hasAdditionalComputers: () => contexts.size > 1,
    async list(): Promise<CustomerHostComputerOption[]> {
      if (busy) throw Error('Finish the current computer action first');
      await exclusive(finishDeletions);
      const options = [];
      for (const id of ['original', ...await catalog()]) {
        const context = await resolve(id), description = await context.describe();
        if (id === 'original' && 'vmId' in description && description.vmId === null && description.name === 'New employee') continue;
        options.push({ id, selected: id === selectedId, ...description, canDelete: Boolean(context.delete) });
      }
      return options;
    },
    create: () => exclusive(async () => {
      await contexts.get(selectedId)!.assertSelectionIdle?.();
      const ids = await catalog();
      if (ids.length >= 31) throw Error('Employee limit reached');
      try { await privateDirectory(root); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; await privateDirectory(root, true); }
      const id = randomUUID();
      const profile = path.join(root, id);
      await privateDirectory(profile, true);
      try {
        const context = await deps.open(profile);
        contexts.set(id, context);
        await deps.storage.put(namespace, 'catalog', { version: 1, ids: [...ids, id] });
      } catch (error) {
        const context = contexts.get(id);
        if (context) await context.dispose();
        contexts.delete(id);
        await fs.promises.rm(profile, { recursive: true });
        throw error;
      }
      const context = await selectContext(id, true);
      await context.show();
    }),
    delete: (id: string) => exclusive(async () => {
      const context = await resolve(id);
      await context.assertSelectionIdle?.();
      if (!context.delete) throw Error('Deletion is not available for this computer');
      await context.delete();
      if (id === 'original') { if(id===selectedId)await context.show(); return; }
      if (selectedId === id) await selectContext('original', true);
      await context.dispose(); contexts.delete(id);
      const pending = await deps.storage.get<unknown>(namespace, 'deletions');
      const ids = pending ? parseCustomerHostComputerCatalog(pending).ids : [];
      await deps.storage.put(namespace, 'deletions', { version: 1, ids: [...new Set([...ids, id])] });
      await finishDeletions();
      await contexts.get(selectedId)!.show();
    }),
    edit: (id: string) => exclusive(async () => {
      await contexts.get(selectedId)!.assertSelectionIdle?.();
      if(!deps.edit)throw Error('Employee settings are unavailable in this Host');
      const previous=selectedId;
      const context=await selectContext(id,false);
      try { await deps.edit(context); } catch(error) { await selectContext(previous,false); throw error; }
    }),
    select: (id: string) => exclusive(async () => {
      await contexts.get(selectedId)!.assertSelectionIdle?.();
      const context = await selectContext(id, true); await context.show();
    }),
    shutdown: (id: string) => exclusive(async () => { await (await resolve(id)).shutdown(); }),
    async dispose() { for (const context of contexts.values()) if (context !== deps.original) await context.dispose(); },
  };
}
