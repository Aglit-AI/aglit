const trimOrEmpty = value => typeof value === 'string' ? value.trim() : '';

/** Existing provider input composition; native instruction channels remain separate. */
function buildProviderInvocationPrompt(input) {
  const provider = trimOrEmpty(input.provider).toLowerCase();
  const systemPrompt = trimOrEmpty(input.systemPrompt);
  const conversationPrefill = trimOrEmpty(input.conversationPrefill);
  const attachmentPromptSection = trimOrEmpty(input.attachmentPromptSection);
  const userQuery = String(input.userQuery ?? '');

  // Grok receives its configured instructions through its instruction files.
  if (provider === 'grok') {
    const parts = [];
    if (conversationPrefill) parts.push(conversationPrefill);
    if (attachmentPromptSection) parts.push(attachmentPromptSection);
    parts.push(userQuery);
    return parts.join('\n\n');
  }

  const parts = [];
  if (systemPrompt) parts.push(`System: ${systemPrompt}`);
  if (conversationPrefill) parts.push(conversationPrefill);
  if (attachmentPromptSection) parts.push(attachmentPromptSection);
  parts.push(userQuery);
  return parts.join('\n\n');
}

module.exports = { buildProviderInvocationPrompt };
