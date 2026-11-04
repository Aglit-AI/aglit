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

export const extractCopilotVerificationUrl = (value: string): string | null => {
  const normalized = stripAnsiSequences(value);
  const match = normalized.match(/https:\/\/github\.com\/login\/device[^\s)]*/i);
  return match?.[0]?.trim() || null;
};

export const extractCopilotDeviceCode = (value: string): string | null => {
  const normalized = stripAnsiSequences(value);
  const patterns = [
    /one[\s-]?time code[:\s]+([a-z0-9-]{4,})/i,
    /user code[:\s]+([a-z0-9-]{4,})/i,
    /enter (?:one[\s-]?time )?code[:\s]+([a-z0-9-]{4,})/i,
    /code[:\s]+([a-z0-9-]{4,})\s+at\s+https:\/\/github\.com\/login\/device/i,
  ];

  for (const pattern of patterns) {
    const match = normalized.match(pattern);
    const deviceCode = match?.[1]?.trim();
    if (deviceCode) {
      return deviceCode.toUpperCase();
    }
  }

  return null;
};
