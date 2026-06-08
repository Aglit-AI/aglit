import { capTerminalContentForVariant } from './terminalContentLimits';
import { hasVisibleTerminalText } from './terminalTextUtils';

export { hasVisibleTerminalText } from './terminalTextUtils';

export const resolveTerminalPreviewContent = ({
  archivedContent,
  directContent,
  liveChunk,
  liveChunkRevision,
}: {
  archivedContent: string | null;
  directContent: string | null;
  liveChunk: string | null;
  liveChunkRevision: number;
}) => {
  const visibleLiveChunk =
    typeof liveChunk === 'string' && hasVisibleTerminalText(liveChunk)
      ? capTerminalContentForVariant(liveChunk, 'compact')
      : null;
  const primaryContent = directContent ?? archivedContent ?? visibleLiveChunk;
  const incrementalChunk =
    directContent === null && archivedContent !== null ? visibleLiveChunk : null;

  return {
    primaryContent,
    incrementalChunk,
    incrementalChunkRevision: incrementalChunk !== null ? liveChunkRevision : 0,
    hasRenderableContent: primaryContent !== null || incrementalChunk !== null,
  };
};
