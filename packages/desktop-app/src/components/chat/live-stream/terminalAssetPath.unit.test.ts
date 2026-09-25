import { isTerminalTranscriptPath } from './terminalAssetPath';

describe('scoped terminal transcript detection', () => {
  it('recognizes archived ANSI with session/device scope and fragments', () => {
    expect(
      isTerminalTranscriptPath(
        '/session-assets/agent/session/terminal-assets/window.ansi?deviceId=mike&workspaceId=work#tail'
      )
    ).toBe(true);
    expect(isTerminalTranscriptPath('https://console.aglit.ai/session-assets/window.ANSI')).toBe(
      true
    );
  });
  it('does not classify visual proof or a query value as an ANSI transcript', () => {
    expect(isTerminalTranscriptPath('/session-assets/frame.png?source=window.ansi')).toBe(false);
    expect(isTerminalTranscriptPath(null)).toBe(false);
  });
});
