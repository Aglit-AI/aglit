export type SharingMode = 'harness-credential' | 'full-proxy';
export type SharingTransport = 'provider-credential' | 'private-endpoint';
export type SharingProtocol = 'responses' | 'anthropic-messages';
export type SharingHarness = 'codex' | 'gemini' | 'claude-code';
export type ProviderSharingRow = Readonly<{
  mode: SharingMode;
  keyMode?: SharingMode;
  protocol?: SharingProtocol;
  harness: SharingHarness;
  pool: boolean;
  broker: boolean;
}>;
export type SharedAccount = {
  id?: string;
  models?: readonly { provider: string }[];
  /** The account holds an access token or key it can issue. */
  issuesCredential?: boolean;
  /** False while the host cannot serve other computers (for example no sharing credential). */
  shareable?: boolean;
};
export type SharedAccountHandling = {
  mode: SharingMode;
  transport: SharingTransport;
  protocol?: SharingProtocol;
  harness: SharingHarness;
  /** May join a team account pool. */
  pool: boolean;
  /** Serves the local Responses broker. */
  broker: boolean;
  /** The host can serve this account to the owner's other computers now. */
  publish: boolean;
};
export const HARNESS_CREDENTIAL: 'harness-credential';
export const FULL_PROXY: 'full-proxy';
export const SHARING_TRANSPORT: Readonly<Record<SharingMode, SharingTransport>>;
export const PROVIDER_SHARING: Readonly<Record<'codex' | 'grok' | 'copilot' | 'gemini' | 'claude' | 'custom', ProviderSharingRow>>;
export const CLAUDE_LOGIN_CONNECTION_ID: 'local:claude';
export function poolMemberProtocol(connectionId: string): SharingProtocol;
export function requestProtocol(request: { metadata?: unknown } | null | undefined): SharingProtocol;
export function providerSharing(account: SharedAccount): ProviderSharingRow;
export function sharedAccountHandling(account: SharedAccount): SharedAccountHandling;
