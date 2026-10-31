/** Installed native UI capability. Public IDs select only within the native account. */
export type MobileComputerPage = { computers: { id: string; name: string }[]; nextCursor?: string };
export interface MobileComputersBridge {
  version: 1; kind: 'mobile-computers';
  list(input?: { cursor?: string }): Promise<MobileComputerPage>;
  create(): Promise<void>;
  select(input: { id: string }): Promise<void>;
  listRemote?(): Promise<{ computers: { id: string; name: string }[] }>;
  selectRemote?(input: { id: string }): Promise<void>;
}
export function getMobileComputersBridge(): MobileComputersBridge | null {
  const bridge = typeof window === 'undefined' ? undefined : (window as unknown as { aglitMobileComputers?: MobileComputersBridge }).aglitMobileComputers;
  return bridge?.version === 1 && bridge.kind === 'mobile-computers' && ['list', 'create', 'select'].every(key => typeof bridge[key as keyof MobileComputersBridge] === 'function') ? bridge : null;
}
export function parseMobileComputerPageInput(input: unknown): { cursor?: string } {
  if (input === undefined) return {};
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => key !== 'cursor')) throw new Error('Closed computer page required');
  const cursor = (input as { cursor?: unknown }).cursor;
  if (cursor !== undefined && (typeof cursor !== 'string' || !/^(legacy|[a-f0-9-]{36})$/.test(cursor))) throw new Error('Invalid computer page');
  return cursor === undefined ? {} : { cursor };
}
export function parseMobileComputerSelection(input: unknown): { id: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).join(',') !== 'id' || typeof (input as { id?: unknown }).id !== 'string' || !/^(legacy|[a-f0-9-]{36})$/.test((input as { id: string }).id)) throw new Error('Closed computer selection required');
  return { id: (input as { id: string }).id };
}

export function parseRemoteMobileComputerSelection(input: unknown): { id: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).join(',') !== 'id' ||
      typeof (input as { id?: unknown }).id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test((input as { id: string }).id)) throw new Error('Closed remote computer selection required');
  return { id: (input as { id: string }).id };
}
