/* eslint-disable no-control-regex */
export const stripAnsiSequences = (value: string): string =>
  value
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-_]/g, '')
    .replace(/\u0007/g, '');

export const normalizeProviderAuthTerminalChunk = (
  value: string
): { normalized: string; chunk: string; compactChunk: string } => {
  const normalized = stripAnsiSequences(value).replace(/[\u0000-\u001f\u007f]/g, ' ');
  const chunk = normalized.toLowerCase();
  return {
    normalized,
    chunk,
    compactChunk: chunk.replace(/\s+/g, ''),
  };
};

export const isClaudeLoginChoicePrompt = (chunk: string, compactChunk: string): boolean =>
  chunk.includes('select login method') ||
  chunk.includes('claude account with subscription') ||
  chunk.includes('sign in with your anthropic account') ||
  compactChunk.includes('selectloginmethod') ||
  compactChunk.includes('claudeaccountwithsubscription');

export const isClaudeGoogleLoginPrompt = (chunk: string, compactChunk: string): boolean =>
  chunk.includes('continue with google') ||
  chunk.includes('sign in with google') ||
  compactChunk.includes('continuewithgoogle') ||
  compactChunk.includes('signinwithgoogle');
