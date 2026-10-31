export type ProviderInvocationPromptInput = {
  provider?: string | null;
  systemPrompt?: string | null;
  conversationPrefill?: string | null;
  attachmentPromptSection?: string | null;
  userQuery: string;
};

export function buildProviderInvocationPrompt(input: ProviderInvocationPromptInput): string;
