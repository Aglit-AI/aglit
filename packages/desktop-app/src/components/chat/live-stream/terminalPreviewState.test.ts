import { describe, expect, it } from '@jest/globals';

import { resolveTerminalPreviewContent } from './terminalPreviewState';

describe('resolveTerminalPreviewContent', () => {
  it('prefers direct live PTY content over archived ANSI content', () => {
    const result = resolveTerminalPreviewContent({
      archivedContent: 'archived output',
      directContent: 'live output',
      liveChunk: 'latest chunk',
      liveChunkRevision: 3,
    });

    expect(result.primaryContent).toBe('live output');
    expect(result.incrementalChunk).toBeNull();
    expect(result.incrementalChunkRevision).toBe(0);
  });

  it('uses archived ANSI content as the base with live chunks appended', () => {
    const result = resolveTerminalPreviewContent({
      archivedContent: 'archived output',
      directContent: null,
      liveChunk: 'latest chunk',
      liveChunkRevision: 5,
    });

    expect(result.primaryContent).toBe('archived output');
    expect(result.incrementalChunk).toBe('latest chunk');
    expect(result.incrementalChunkRevision).toBe(5);
  });

  it('falls back to the live chunk when no full content is available yet', () => {
    const result = resolveTerminalPreviewContent({
      archivedContent: null,
      directContent: null,
      liveChunk: 'live chunk only',
      liveChunkRevision: 1,
    });

    expect(result.primaryContent).toBe('live chunk only');
    expect(result.incrementalChunk).toBeNull();
    expect(result.incrementalChunkRevision).toBe(0);
    expect(result.hasRenderableContent).toBe(true);
  });

  it('ignores ANSI-only chunks that do not render visible text', () => {
    const result = resolveTerminalPreviewContent({
      archivedContent: null,
      directContent: null,
      liveChunk: '\u001b[2J\u001b[H',
      liveChunkRevision: 2,
    });

    expect(result.primaryContent).toBeNull();
    expect(result.incrementalChunk).toBeNull();
    expect(result.hasRenderableContent).toBe(false);
  });

  it('ignores internal Aglit query marker chunks that do not render visible text', () => {
    const result = resolveTerminalPreviewContent({
      archivedContent: null,
      directContent: null,
      liveChunk: '\\u001b]1337;__AGLIT_QUERY_abc123_START__\\u0007',
      liveChunkRevision: 3,
    });

    expect(result.primaryContent).toBeNull();
    expect(result.incrementalChunk).toBeNull();
    expect(result.hasRenderableContent).toBe(false);
  });
});
