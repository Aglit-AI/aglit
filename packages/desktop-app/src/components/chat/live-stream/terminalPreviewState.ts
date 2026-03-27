import { capTerminalContentForVariant } from './terminalContentLimits';

// ANSI/terminal cleaning patterns (control chars); rule disabled intentionally.
// eslint-disable-next-line no-control-regex
const OSC_SEQUENCE_REGEX = /\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;
// eslint-disable-next-line no-control-regex
const CSI_SEQUENCE_REGEX = /\u001b\[[0-?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex
const ESC_SEQUENCE_REGEX = /\u001b[@-Z\\-_]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/g;

export const hasVisibleTerminalText = (value: string): boolean => {
  if (!value) return false;
  const withoutOsc = value.replace(OSC_SEQUENCE_REGEX, '');
  const withoutCsi = withoutOsc.replace(CSI_SEQUENCE_REGEX, '');
  const withoutEsc = withoutCsi.replace(ESC_SEQUENCE_REGEX, '');
  const withoutControls = withoutEsc.replace(CONTROL_CHARS_REGEX, '');
  return withoutControls.trim().length > 0;
};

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
