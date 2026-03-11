import {
  extractCopilotDeviceCode,
  extractCopilotVerificationUrl,
  isClaudeGoogleLoginPrompt,
  isClaudeLoginChoicePrompt,
  normalizeProviderAuthTerminalChunk,
} from './providerAuthTerminalPrompts';

describe('providerAuthTerminalPrompts', () => {
  it('normalizes ANSI-heavy Claude login-method prompts', () => {
    const raw =
      '\u001b[1CSelect\u001b[1Clogin\u001b[1Cmethod:\r\n' +
      '\u001b[1C\u001b[38;2;177;185;249m❯\u001b[1C1.\u001b[1CClaude\u001b[1Caccount\u001b[1Cwith\u001b[1Csubscription';
    const { chunk, compactChunk } = normalizeProviderAuthTerminalChunk(raw);

    expect(chunk).toContain('selectloginmethod');
    expect(compactChunk).toContain('selectloginmethod');
    expect(isClaudeLoginChoicePrompt(chunk, compactChunk)).toBe(true);
  });

  it('detects Continue with Google prompt when ANSI cursor controls split words', () => {
    const raw =
      '\u001b[1CContinue\u001b[1Cwith\u001b[1CGoogle\r\n' +
      '\u001b[2mPress Enter to continue\u001b[22m';
    const { chunk, compactChunk } = normalizeProviderAuthTerminalChunk(raw);

    expect(isClaudeGoogleLoginPrompt(chunk, compactChunk)).toBe(true);
  });

  it('does not match unrelated terminal output', () => {
    const { chunk, compactChunk } = normalizeProviderAuthTerminalChunk(
      'Welcome to Claude Code.\r\nType /help for commands.'
    );
    expect(isClaudeLoginChoicePrompt(chunk, compactChunk)).toBe(false);
    expect(isClaudeGoogleLoginPrompt(chunk, compactChunk)).toBe(false);
  });

  it('extracts Copilot device-flow details from terminal output', () => {
    const raw =
      '\u001b[32mFirst copy your one-time code:\u001b[0m ABCD-EFGH\r\n' +
      'Open this URL to continue in your browser: https://github.com/login/device';

    expect(extractCopilotDeviceCode(raw)).toBe('ABCD-EFGH');
    expect(extractCopilotVerificationUrl(raw)).toBe('https://github.com/login/device');
  });

  it('extracts Copilot device code from enter-code phrasing', () => {
    const raw = 'Enter code wxyz-1234 at https://github.com/login/device to continue.';

    expect(extractCopilotDeviceCode(raw)).toBe('WXYZ-1234');
  });
});
