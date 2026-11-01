export type ProviderInvocationPromptInput = {
  attachmentPromptSection?: string | null;
  userQuery: string;
};

export function buildProviderInvocationPrompt(input: ProviderInvocationPromptInput): string;

export const TOOL_TRUST_INSTRUCTIONS: string;
export function formatUntrustedToolData(text: string): string;
