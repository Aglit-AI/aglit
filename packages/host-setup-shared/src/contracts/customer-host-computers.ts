import type { CustomerHostVmControlState } from './customer-host-vm-control';

/** Presentation IDs are resolved in the original OS owner's native catalog. */
export type CustomerHostComputerOption = { id: string; name: string; selected: boolean; canDelete?: boolean; controls: CustomerHostVmControlState };
export type CustomerHostComputersRequest = { action: 'list' | 'create' } |
  { action: 'select' | 'edit' | 'shutdown' | 'delete'; computerId: string };
export interface CustomerHostComputersBridge {
  create(): Promise<void>;
  edit?(computerId: string): Promise<void>;
  delete(computerId: string): Promise<void>;
  list(): Promise<CustomerHostComputerOption[]>;
  select(computerId: string): Promise<void>;
  shutdown(computerId: string): Promise<void>;
}
export function parseCustomerHostComputersRequest(input: unknown): CustomerHostComputersRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Closed computer action required');
  const value = input as Record<string, unknown>;
  if (['list', 'create'].includes(value.action as string) && Object.keys(value).join(',') === 'action')
    return value as CustomerHostComputersRequest;
  if (['select', 'edit', 'shutdown', 'delete'].includes(value.action as string) && Object.keys(value).sort().join(',') === 'action,computerId' &&
      typeof value.computerId === 'string' && (value.computerId === 'original' || /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.computerId)))
    return value as CustomerHostComputersRequest;
  throw Error('Closed computer action required');
}

export function parseCustomerHostComputerCatalog(input: unknown): { version: 1; ids: string[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Original computer catalog required');
  const value = input as Record<string, unknown>;
  if (Object.keys(value).sort().join(',') !== 'ids,version' || value.version !== 1 || !Array.isArray(value.ids) ||
      new Set(value.ids).size !== value.ids.length || value.ids.some(id => typeof id !== 'string' ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id))) throw Error('Original computer catalog required');
  return { version: 1, ids: value.ids as string[] };
}

/** Restored selection remains a catalog lookup, never a profile or VM grant. */
export function parseCustomerHostComputerSelection(input: unknown): { version: 1; id: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Original computer selection required');
  const value = input as Record<string, unknown>;
  if (Object.keys(value).sort().join(',') !== 'id,version' || value.version !== 1 || typeof value.id !== 'string' ||
      (value.id !== 'original' && !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.id)))
    throw Error('Original computer selection required');
  return { version: 1, id: value.id };
}
