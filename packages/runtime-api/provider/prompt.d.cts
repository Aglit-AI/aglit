export type ProviderInvocationPromptInput = {
  attachmentPromptSection?: string | null;
  userQuery: string;
};

export function buildProviderInvocationPrompt(input: ProviderInvocationPromptInput): string;
