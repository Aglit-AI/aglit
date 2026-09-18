export type ProviderInvocationPromptInput = {
  provider?: string | null;
  systemPrompt?: string | null;
  conversationPrefill?: string | null;
  attachmentPromptSection?: string | null;
  userQuery: string;
};

const trimOrEmpty = (value: string | null | undefined): string =>
  typeof value === 'string' ? value.trim() : '';

const usesInstructionFiles = (provider: string): boolean =>
  provider === 'grok' || provider === 'hermes';

/**
 * Grok and Hermes receive runtime instructions through AGENTS.md / rules /
 * `--system-prompt-override`, not by stuffing System: into the user turn.
 */
export const buildProviderInvocationPrompt = (input: ProviderInvocationPromptInput): string => {
  const provider = trimOrEmpty(input.provider).toLowerCase();
  const systemPrompt = trimOrEmpty(input.systemPrompt);
  const conversationPrefill = trimOrEmpty(input.conversationPrefill);
  const attachmentPromptSection = trimOrEmpty(input.attachmentPromptSection);
  const userQuery = String(input.userQuery ?? '');

  if (usesInstructionFiles(provider)) {
    const parts: string[] = [];
    if (conversationPrefill) {
      parts.push(conversationPrefill);
    }
    if (attachmentPromptSection) {
      parts.push(attachmentPromptSection);
    }
    parts.push(userQuery);
    return parts.join('\n\n');
  }

  const parts: string[] = [];
  if (systemPrompt) {
    parts.push(`System: ${systemPrompt}`);
  }
  if (conversationPrefill) {
    parts.push(conversationPrefill);
  }
  if (attachmentPromptSection) {
    parts.push(attachmentPromptSection);
  }
  parts.push(userQuery);
  return parts.join('\n\n');
};
