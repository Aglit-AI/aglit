import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(
  path.resolve(__dirname, './FormattedToolRequestAndResponse.tsx'),
  'utf8'
);

describe('p1_terminal timeline preview routing', () => {
  it('renders the real terminal stream snapshot for explicit terminal views', () => {
    expect(source).toContain("case 'view':");
    expect(source).toContain('const terminalWindowId =');
    expect(source).toContain('<TerminalSnapshotPreview');
    expect(source).toContain(
      'streamId={previewStreamId ?? soleTerminalPreviewStreamId ?? terminalWindowId}'
    );
    expect(source).toContain('terminalSessionId={terminalWindowId}');
  });

  it('uses terminal-native surfaces for text responses and explicit view snapshots', () => {
    expect(source).toContain('<TerminalTypeResponse');
    expect(source).toContain('<TerminalSnapshotPreview');
  });

  it('uses the sole persisted terminal stream for legacy calls that only stored the chat id', () => {
    expect(source).toContain('effectiveLiveStreams.filter(isTerminalStream)');
    expect(source).toContain('terminalStreams.length === 1');
    expect(source).toContain('previewStreamId ?? soleTerminalPreviewStreamId ?? terminalWindowId');
  });

  it('keeps terminal type and query results on the terminal response path', () => {
    expect(source).toContain("case 'type':");
    expect(source).toContain("case 'query':");
    expect(source).toContain('<TerminalTypeResponse');
  });
});
