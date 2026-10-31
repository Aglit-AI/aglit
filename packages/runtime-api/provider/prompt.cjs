const trimOrEmpty = value => typeof value === 'string' ? value.trim() : '';

/** Native Codex sessions own context; only the new input and attachments are sent. */
function buildProviderInvocationPrompt(input) {
  const parts = [];
  const attachmentPromptSection = trimOrEmpty(input.attachmentPromptSection);
  if (attachmentPromptSection) parts.push(attachmentPromptSection);
  parts.push(String(input.userQuery ?? ''));
  return parts.join('\n\n');
}
module.exports = { buildProviderInvocationPrompt };
