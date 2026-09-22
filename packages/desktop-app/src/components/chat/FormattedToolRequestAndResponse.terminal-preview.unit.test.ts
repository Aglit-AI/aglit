import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(
  path.resolve(__dirname, './FormattedToolRequestAndResponse.tsx'),
  'utf8'
);

describe('p1_terminal timeline preview routing', () => {
  it('renders the real terminal stream snapshot for explicit terminal views', () => {
    expect(source).toContain("case 'p1_terminal': {");
    expect(source).toContain('const terminalWindowId =');
    expect(source).toContain('<TerminalSnapshotPreview');
    expect(source).toContain('streamId={terminalStreamId}');
    expect(source).toContain('terminalSessionId={terminalWindowId}');
  });

  it('uses terminal-native surfaces for text responses and explicit view snapshots', () => {
    expect(source).toContain('<TerminalSnapshotPreview');
    expect(source).toContain('return renderTerminalPreview();');
  });

  it('uses the sole persisted terminal stream for legacy calls that only stored the chat id', () => {
    expect(source).toContain('effectiveLiveStreams.filter(isTerminalStream)');
    expect(source).toContain('terminalStreams.length === 1');
    expect(source).toContain('terminalWindowId ??');
    expect(source).toContain('soleTerminalPreviewStreamId');
  });

  it('keeps terminal type output on terminal-native response paths', () => {
    expect(source).toContain("case 'p1_terminal': {");
    expect(source).toContain('return renderTerminalPreview();');
    expect(source).toContain('const terminalOutput =');
    expect(source).toContain('typedTerminalOutput?.output');
    expect(source).toContain('extractTypedOutput<{ output?: string }>');
    expect(source).not.toContain('const directCandidates = [');
    expect(source).not.toContain('const businessText = text.split');
    expect(source).toContain('const executedCommand =');
    expect(source).toContain('executedCommand={executedCommand}');
  });

  it('collapses an empty terminal open response in timeline previews', () => {
    expect(source).toContain("action === 'open' ? null");
    expect(source).toContain("emptyWhenNoContent={isTimelinePreview && action === 'open'}");
    expect(source).toContain('title={toTrimmedString(previewMeta?.displayName) ?? undefined}');
  });
});
