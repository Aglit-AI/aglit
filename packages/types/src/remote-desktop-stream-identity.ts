/** Primary-display aliases must identify one persistent media source. */
export const normalizePrimaryDesktopStreamId = (
  streamId: string | null | undefined,
  streamType: string | null | undefined,
  displayId?: number | null
): string | null | undefined =>
  streamType === 'desktop' &&
  streamId?.trim().toLowerCase() === 'desktop' &&
  (displayId == null || displayId === 1)
    ? 'display-1'
    : streamId;
