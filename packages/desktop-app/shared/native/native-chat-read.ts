/** Memory-only presentation continuity; never API credentials or persisted transcript data. */
export type NativeChatReadScope = { kind: 'native-local'; namespace: string; epoch: number };
export type NativeChatReadReceipt = NativeChatReadScope & {
  sessionId: string;
  employeeId: string;
  deviceId: string;
};
export type NativeChatReadBridge = {
  scope: () => NativeChatReadScope | null;
  read: (request: { path: string }) => Promise<{ data: unknown; receipt: NativeChatReadReceipt | null }>;
  onInvalidated: (listener: () => void) => () => void;
};
