import { extractToolFramePath, extractTypedOutput, normalizeTerminalOutput } from './shared';

describe('extractTypedOutput', () => {
  it('does not mistake a target-only MCP envelope for terminal output', () => {
    const output = { output: 'progress check completed', processStatus: 'idle' };
    expect(
      extractTypedOutput({
        structuredContent: { target: { windowId: 'terminal-1' } },
        _meta: { result: output },
      })
    ).toEqual(output);
  });

  it('reads audited output when structuredContent contains only resource links', () => {
    const output = { output: '16 tests passed' };
    expect(
      extractTypedOutput(
        {
          structuredContent: {
            sessionResourceUri: '/session-resources/terminal',
            sessionResourceMarkdown: 'Open terminal',
          },
        },
        { result: output }
      )
    ).toEqual(output);
  });
  it('reads completed MCP task output ahead of presentation metadata', () => {
    const output = { success: true, tasks: [{ id: 'task', name: 'Review release' }] };
    expect(
      extractTypedOutput(
        { structuredContent: output, _meta: { action: 'list', executionId: 'execution' } },
        { action: 'list', displayName: 'Task', sessionId: 'session' }
      )
    ).toEqual(output);
  });

  it('reads the same canonical output from a persisted JSON envelope', () => {
    const output = { success: true, task: { id: 'task', name: 'Review release' } };
    expect(extractTypedOutput(JSON.stringify({ structuredContent: output }))).toEqual(output);
  });

  it('preserves legacy business output carried by execution metadata', () => {
    const output = { success: true, tasks: [] };
    expect(extractTypedOutput(null, { result: output })).toEqual(output);
  });

  it('does not let the merged presentation contract hide file content', () => {
    const output = { filePath: '/tmp/report.txt', content: 'Verified report' };
    expect(
      extractTypedOutput(output, {
        resolvedToolId: 'p1_file',
        displayName: 'File',
        actionLabel: 'Read file',
        appId: 'files',
        appIcon: 'file-icon',
        toolReason: 'Read report',
      })
    ).toEqual(output);
  });
});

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
