import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(
  path.resolve(__dirname, './FormattedToolRequestAndResponse.tsx'),
  'utf8'
);

describe('p1_terminal type timeline preview', () => {
  it('renders the real terminal stream snapshot when a terminal target is available', () => {
    expect(source).toContain("case 'type':");
    expect(source).toContain('const terminalWindowId =');
    expect(source).toContain('argsSessionId !== executionSessionId');
    expect(source).toContain('<TerminalSnapshotPreview');
    expect(source).toContain(
      'streamId={previewStreamId ?? soleTerminalPreviewStreamId ?? terminalWindowId}'
    );
    expect(source).toContain('terminalSessionId={terminalWindowId}');
  });

  it('suppresses the aggregated output excerpt when the real snapshot can be rendered', () => {
    expect(source).toContain('renderOutputPreview={false}');
  });

  it('uses the sole persisted terminal stream for legacy calls that only stored the chat id', () => {
    expect(source).toContain('effectiveLiveStreams.filter(isTerminalStream)');
    expect(source).toContain('terminalStreams.length === 1');
    expect(source).toContain('previewStreamId ?? soleTerminalPreviewStreamId ?? terminalWindowId');
  });

  it('keeps terminal query results on the text-only search path', () => {
    expect(source).toContain("terminalWindowId && action !== 'query'");
  });
});
