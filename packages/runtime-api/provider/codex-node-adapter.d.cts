import type { AdapterInvocationContext, HarnessAdapter, ProviderPlanInfo } from './contracts.cjs';

type Environment = Record<string, string | undefined>;
type BrowserOptions = { source: string; home: string; affinityId: string };
type BrowserHeaders = Readonly<{
  authorization: string;
  'x-aglit-session-id': string;
  'x-aglit-guest-session-id': string;
}>;
type BrowserConfig = { config: string; marketplacePath: string; customerCaptureConsent?: true };

/** Capability implementations are supplied by the execution platform, never provider input. */
export interface CodexSystemBindings<Guard extends { manifestPath: string }> {
  PathManager: {
    getCodexCliPath(): string;
    getShortPath(value: string): string;
    getNodeExecutablePath(): string;
    getCodexConfigDir(): string;
    getCodexXdgConfigDir(): string;
    getUserDataPath(): string;
    getProviderHomes(): { codex: { configDir: string } };
    assertRuntimeOwnedSessionPath(sessionPath: string): void;
    isDevMode(): boolean;
  };
  usesCustomerDevelopmentCodexAccount(): boolean;
  removeDevelopmentCodexProxyEnvironment(env: Environment): void;
  createCodexNativeGuard(env: Environment, nodeExecutable: string): Guard;
  codexNativeGuardManifest(guard: Guard): string;
  CODEX_MCP_ONLY_GUARD: string;
  prepareCodexBrowserAuthRelay(options: BrowserOptions & { proxyBaseUrl: string; customerHeaders?: BrowserHeaders }): BrowserConfig;
  prepareCodexBrowserLocalRuntime(options: BrowserOptions): BrowserConfig;
  resolveCustomerNativeBrowserClient(options: {
    profile: string; sessionId: string; signal: AbortSignal; assertGuestSession(): Promise<void>;
  }): Promise<{ proxyBaseUrl: string; assertLive(): Promise<void>; headers(affinityId: string): BrowserHeaders }>;
  assertCustomerNativeBrowserSession(profile: string, sessionId: string, signal: AbortSignal): Promise<void>;
  resolveCustomerGuestNativePluginAssets(): string | undefined;
  ensureNativeBrowserExtension(source: string, agentId: string): Promise<boolean>;
  materializeCodexValidationSkillsAsync(options: { projectRoot: string; codexSkillsDirectory: string }): Promise<unknown>;
  refreshCodexAgentSkills(agentId: string, codexSkillsDirectory: string): Promise<unknown>;
  resolveProviderPlanInfo(provider: 'codex'): ProviderPlanInfo;
  normalizeCodexCompatibleModel(provider: string | null | undefined, model: string | null | undefined): string | null;
  buildCodexNativeSearchGuardSource(options: { rgPath: string; workspacePath: string; memoryPath?: string }): string;
  CODEX_NATIVE_SEARCH_HOOK_FILENAME: string;
  resolveCodexNativeSearchBinary(envPath?: string): string | null;
  flushNativeControl(context: AdapterInvocationContext): Promise<void>;
  recordDelegatedRepairProviderEvent(sessionId: string, provider: string, event: unknown): { message: string; severity: string; fingerprint: string } | null;
  recordDelegatedRepairQuotaFailure(sessionId: string, provider: string): unknown;
  observeCodexLifecycleHook(context: AdapterInvocationContext, hook: Record<string, any>): Promise<void>;
  writeCodexLifecycleHook(env: Environment): void;
}

export type CodexSystemAdapter = HarnessAdapter & Required<Pick<HarnessAdapter,
  'handleInvocationStart' | 'shouldFilterPlainTextLine' | 'handleStdoutChunk' |
  'handleStderrChunk' | 'handleInvocationEvent' | 'handleProcessExit' |
  'flushPostToolResults' | 'handleStreamEvent'
>>;
export function createCodexSystemAdapter<Guard extends { manifestPath: string }>(bindings: CodexSystemBindings<Guard>): new () => CodexSystemAdapter;
export function resolveCodexOpenAiCompatibleBaseUrl(baseUrl: string | null | undefined): string;
export function stableSerialize(value: unknown): string;
export function computeArgumentsHash(value: unknown): string;
