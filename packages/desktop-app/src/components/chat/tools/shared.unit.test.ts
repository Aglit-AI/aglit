import { normalizeTerminalOutput } from './shared';

describe('normalizeTerminalOutput', () => {
  it('strips appended terminal history helper text from previews', () => {
    const output = [
      'command output',
      '',
      '**Explore Terminal History**',
      'Terminal log: `~/terminal.json`',
      '- View full output: `jq ...`',
    ].join('\n');

    expect(normalizeTerminalOutput(output)).toBe('command output');
  });

  it('strips terminal history helper text case-insensitively', () => {
    const output = 'command output\n\n**Explore Terminal history**\nTerminal log: `~/terminal.json`';

    expect(normalizeTerminalOutput(output)).toBe('command output');
  });
});
