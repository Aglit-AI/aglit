/// <reference types="jest" />

import { PROMPT_REGEX, sanitizeTerminalOutput } from './terminal-output-service';

describe('terminal prompt detection', () => {
  it('matches zsh prompts with a user, host, working directory, and percent prompt', () => {
    expect(PROMPT_REGEX.test('admin@demo-mac-vm aglit-ai %')).toBe(true);
  });

  it('matches compact shell prompts', () => {
    expect(PROMPT_REGEX.test('$')).toBe(true);
    expect(PROMPT_REGEX.test('project %')).toBe(true);
    expect(PROMPT_REGEX.test('➜ aglit-ai git:(master)')).toBe(true);
  });

  it('cleans PTY echo noise from type-tool command output', () => {
    const command =
      'mkdir -p /tmp/handy-gmail-rl-e2e && cd /tmp/handy-gmail-rl-e2e && pwd\n';
    const rawOutput = [
      'm\bmkdir -p /tmp/handy-gmail-rl-e2e && cd /tm\rp/ha\r\nndy-gmail-rl-e2e && pwd\r\n',
      '\u0007/tmp/handy-gmail-rl-e2e\n',
      'admin@demo-mac-vm handy-gmail-rl-e2e % \r\n',
    ].join('');

    expect(sanitizeTerminalOutput(rawOutput, command)).toBe('/tmp/handy-gmail-rl-e2e');
  });
});
