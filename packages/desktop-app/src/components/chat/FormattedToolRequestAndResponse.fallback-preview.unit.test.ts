import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(
  path.resolve(__dirname, './FormattedToolRequestAndResponse.tsx'),
  'utf8'
);

describe('generic tool timeline previews', () => {
  it('renders a compact summary outside developer mode instead of an empty card', () => {
    expect(source).toContain('const renderFallbackSummary');
    expect(source).not.toContain('renderFallbackGrid');
    expect(source).not.toContain('flattenKeyValues');
    expect(source).not.toContain('developerModeEnabled || isTimelinePreview');
    expect(source).toContain('const fallbackResponse = renderFallbackSummary(');
  });

  it('uses audited presentation labels before internal tool identifiers', () => {
    expect(source).toContain('toTrimmedString(previewMeta?.actionLabel)');
    expect(source).toContain('toTrimmedString(previewMeta?.displayName)');
    expect(source).toContain('<StandardToolPreview');
  });

  it('does not add tool-specific branches for standard presentation changes', () => {
    expect(source).not.toContain("(typedToolId as string) === 'p1_employee'");
    expect(source).not.toContain('resolveEmployeePreviewText');
  });

  it('falls back for chat actions without specialized renderers', () => {
    expect(source).toContain(
      '// Keep the timeline card non-empty for actions without a specialized renderer.'
    );
    expect(source).toContain('return showResponse ? fallbackResponse : fallbackRequest;');
  });

  it('routes session file creation through the structured write preview', () => {
    expect(source).toContain("case 'session_write':");
    expect(source).toContain(
      "<FileWritePreview filePath={filePath!} content={content || ''} language={language} />"
    );
  });
});
