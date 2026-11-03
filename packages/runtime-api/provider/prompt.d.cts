export type ProviderInvocationPromptInput = {
  attachmentPromptSection?: string | null;
  userQuery: string;
};

export function buildProviderInvocationPrompt(input: ProviderInvocationPromptInput): string;

export const TOOL_TRUST_INSTRUCTIONS: string;
export function formatUntrustedToolData(text: string): string;

export function buildEmployeeSystemPrompt(input?: { systemPrompt?: string; platformInstructions?: string }): string;

export const COMMON_PROMPT_HINTS: string;
