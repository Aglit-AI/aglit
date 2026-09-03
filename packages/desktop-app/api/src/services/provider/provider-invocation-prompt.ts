export type ProviderInvocationPromptInput = {
  provider?: string | null;
  systemPrompt?: string | null;
  conversationPrefill?: string | null;
  attachmentPromptSection?: string | null;
  userQuery: string;
};

const trimOrEmpty = (value: string | null | undefined): string =>
  typeof value === 'string' ? value.trim() : '';

/**
 * Grok CLI wraps the entire `-p` payload in `<user_query>`. If that payload starts with Aglit's
 * runtime system prompt, Grok treats the turn as a system-instruction dump and greets instead of
 * executing the user's actual request. Put the user request first for Grok; keep System-then-User
 * for other providers.
 */
export const buildProviderInvocationPrompt = (
  input: ProviderInvocationPromptInput
): string => {
  const provider = trimOrEmpty(input.provider).toLowerCase();
  const systemPrompt = trimOrEmpty(input.systemPrompt);
  const conversationPrefill = trimOrEmpty(input.conversationPrefill);
  const attachmentPromptSection = trimOrEmpty(input.attachmentPromptSection);
  const userQuery = String(input.userQuery ?? '');

  if (provider === 'grok') {
    const parts = [`User request:\n${userQuery}`];
    if (conversationPrefill) {
      parts.push(conversationPrefill);
    }
    if (attachmentPromptSection) {
      parts.push(attachmentPromptSection);
    }
    if (systemPrompt) {
      parts.push(`Runtime instructions (not the user request):\n${systemPrompt}`);
    }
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
