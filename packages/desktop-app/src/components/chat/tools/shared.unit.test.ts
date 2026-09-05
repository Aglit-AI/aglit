import { extractToolFramePath, normalizeTerminalOutput } from './shared';

describe('extractToolFramePath', () => {
  it('reads the direct latestFramePath emitted by browser tools', () => {
    expect(
      extractToolFramePath({ latestFramePath: '/session-assets/browser/frame-latest.png' })
    ).toBe('/session-assets/browser/frame-latest.png');
  });

  it('prefers the explicit nested after frame', () => {
    expect(
      extractToolFramePath({
        afterFrame: { path: '/session-assets/browser/frame-after.png' },
        latestFramePath: '/session-assets/browser/frame-latest.png',
      })
    ).toBe('/session-assets/browser/frame-after.png');
  });

  it('reads persisted imageAssetUri after slim browser shaping', () => {
    expect(
      extractToolFramePath({
        action: 'switch_tab',
        success: true,
        imageAssetUri: '/session-assets/agent/session/browser/switch-tab.png',
      })
    ).toBe('/session-assets/agent/session/browser/switch-tab.png');
  });

  it('reads imageAssetUri from a nested result envelope', () => {
    expect(
      extractToolFramePath({
        result: {
          imageAssetUri: '/session-assets/agent/session/browser/switch-tab.png',
        },
      })
    ).toBe('/session-assets/agent/session/browser/switch-tab.png');
  });
});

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
    const output =
      'command output\n\n**Explore Terminal history**\nTerminal log: `~/terminal.json`';

    expect(normalizeTerminalOutput(output)).toBe('command output');
  });
});
