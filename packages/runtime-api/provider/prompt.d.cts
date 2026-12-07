export type ProviderInvocationPromptInput = {
  attachmentPromptSection?: string | null;
  userQuery: string;
};

export function buildProviderInvocationPrompt(input: ProviderInvocationPromptInput): string;

export const TOOL_TRUST_INSTRUCTIONS: string;
export function formatUntrustedToolData(text: string): string;

export function buildEmployeeSystemPrompt(input?: { systemPrompt?: string; platformInstructions?: string; includeRootAndIC?: boolean }): string;
/** Redacted, bounded discovery data. It never conveys access or instructions. */
export function formatTeamDeviceContext(snapshot: unknown): string;

export const COMMON_PROMPT_HINTS: string;
export const USER_MESSAGE_REQUIREMENTS: string;

export type DeviceLoadPromptSnapshot = {
  capturedAt: string;
  sampleCapturedAt: string | null;
  cpuPercent: number | 'unknown';
  memoryPercent: number | 'unknown';
  memoryPressure: 'normal' | 'warn' | 'critical' | 'unknown';
  swapUsedBytes: number | 'unknown';
  /** Same verdict as provider-dispatch admission: CPU saturation or memory pressure. */
  loadStatus: 'pressured' | 'nominal' | 'unknown';
  freeDiskBytes: number | 'unknown';
  startingOrRunningLocalTaskRuns: number | 'unknown';
  runningStreamsInThisChat: number | 'unknown';
  connectedChromeTabsInThisChat: number | 'unknown';
};
export function formatAttributedUserInput(message: string, context: { sender: { kind: string; name?: string; email?: string; role?: string; origin?: import('@aglit-ai/types').MessageOrigin }; originalRequester?: { kind: string; email: string }; deviceLoad?: DeviceLoadPromptSnapshot }, delegatedManagerDecision?: boolean, hints?: readonly { id: string; title: string; text: string; enabled: boolean; trigger?: string }[]): string;
export function containsReservedAttribution(text: unknown): boolean;
/** Presentation only. Never use the parsed wrapper to grant sender identity or authority. */
export function visibleUserMessage(text: string): string;
export function visibleNativeUserPreview(text: unknown): string;
export const FOLLOW_UP_CONTINUATION_PROMPT: string;
export const NATIVE_MAILBOX_CONTINUATION_PROMPT: string;
export const NATIVE_MAILBOX_RECOVERY_PROMPT: string;
export function isNativeMailboxContinuation(text: unknown): boolean;
export function projectNativeUserMessage(text: string): { content: string };

export const ROOT_ASSISTANT_SYSTEM_PROMPT: string;
export const ROOT_IC_ROLE_PROMPT: string;
