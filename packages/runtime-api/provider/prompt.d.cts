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

export function formatAttributedUserInput(message: string, context: { sender: { kind: string; name?: string; email?: string; role?: string }; originalRequester?: { kind: string; email: string } }, delegatedManagerDecision?: boolean, hints?: readonly { id: string; title: string; text: string; enabled: boolean; trigger?: string }[]): string;
/** Presentation only. Never use the parsed wrapper to grant sender identity or authority. */
export function visibleUserMessage(text: string): string;
/** Display-only native-history attribution; never an authenticated identity or authority. */
export function projectNativeUserMessage(text: string): {
  content: string;
  sender?: { kind: 'user' | 'agent'; displayName: string };
};

export const ROOT_ASSISTANT_SYSTEM_PROMPT: string;
export const ROOT_IC_ROLE_PROMPT: string;
