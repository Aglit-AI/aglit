export type NativeImportOwner = Readonly<{
  deviceId: string;
  employeeId: string;
  accountNamespace: string;
  profileRoot: string;
  employeeRoot: string;
  /** Backend-admitted homes; never derive this list from an HTTP plan. */
  admittedTargetHomes: readonly string[];
}>;
export type NativeImportReader = {
  request(method: string, params: Record<string, unknown>): Promise<any>;
  /** Omit for an already initialized retained owner. */
  initialize?(): Promise<void>;
  close(): Promise<void>;
};
/** Standalone original-device operator adapter; native composition can supply its retained owner instead. */
export function createNativeImportReader(codex: string, home: string, options?: { handoff?: boolean }): NativeImportReader;
/** Internal owner operation. A browser plan is never an authorization capability. */
export function installOwnerPlan(options: {
  planPath: string;
  upstream: string;
  python: string;
  codex: string;
  /** Runtime-owned unpacked converter when the installer is bundled. */
  converterPath?: string;
  authorize(): Promise<NativeImportOwner>;
  /** Native composition can reuse its retained owner. close must release only this lease. */
  requestFactory?(codex: string, home: string): NativeImportReader;
}): Promise<{
  kind: 'aglit-native-history-import-v1';
  entries: Array<Record<string, unknown>>;
  inferenceCalls: 0;
}>;
