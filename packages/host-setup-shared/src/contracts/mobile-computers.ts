/** Installed native UI capability. Public IDs select only within the native account. */
export type MobileComputerPage = { computers: { id: string; name: string; preview?: string; background?: string; canDelete?: boolean; canSelect?: boolean }[]; nextCursor?: string };
export type MobileRemoteEmployee = { id: string; name: string; team?: string; connectionWarning?: 'disconnected' | 'pairing'; lastDesktopFrameUrl?: string; lastDesktopFrameUpdatedAt?: string; platform?: 'mac' | 'win' | 'linux' };
export interface MobileComputersBridge {
  version: 1; kind: 'mobile-computers';
  initialLocalEmployee?: Readonly<Pick<MobileComputerPage['computers'][number], 'id' | 'name'>>;
  /** App-owned, account-bound disk adapter for the shared synchronization engine. */
  syncStorage?(input: unknown): Promise<unknown>;
  create?(): Promise<void>;
  delete?(input: { id: string }): Promise<void>;
  list(input?: { cursor?: string }): Promise<MobileComputerPage>;
  listOther?(input?: { cursor?: string }): Promise<MobileComputerPage>;
  /** Return to the native account sign-in screen; grants no remote access. */
  signIn?(): Promise<void>;
  /** Verified computers in the active account, scoped to this document installation. */
  notificationScope?: string;
  notificationDevices?(): Promise<{ id: string; name: string }[]>;
  notificationAction?(input: unknown): Promise<unknown>;
  listRemote?(input?: { includeConnectionWarnings: true }): Promise<{ employees: MobileRemoteEmployee[] }>;
  editRemote?(input: { id: string }): Promise<void>;
  removeRemote?(input: { id: string }): Promise<void>;
  selectRemote?(input: { id: string }): Promise<void>;
  select(input: { id: string }): Promise<void>;
  edit?(input: { id: string }): Promise<void>;
}
export function getMobileComputersBridge(): MobileComputersBridge | null {
  const bridge = typeof window === 'undefined' ? undefined : (window as unknown as { aglitMobileComputers?: MobileComputersBridge }).aglitMobileComputers;
  return bridge?.version === 1 && bridge.kind === 'mobile-computers' && ['list', 'select'].every(key => typeof bridge[key as keyof MobileComputersBridge] === 'function') ? bridge : null;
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

export function parseMobileRemoteEmployeeSelection(input: unknown): { id: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).join(',') !== 'id' || typeof (input as { id?: unknown }).id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test((input as { id: string }).id)) throw new Error('Closed remote employee selection required');
  return { id: (input as { id: string }).id };
}
