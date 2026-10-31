export type ResolveDesktopStreamPanePercentInput = {
  requestedPercent: number;
  viewportWidth: number;
  minStreamPercent: number;
  maxStreamPercent: number;
  minChatWidth: number;
  gutterWidth: number;
};

export const resolveDesktopStreamPanePercent = ({
  requestedPercent,
  viewportWidth,
  minStreamPercent,
  maxStreamPercent,
  minChatWidth,
  gutterWidth,
}: ResolveDesktopStreamPanePercentInput): number => {
  const availableWidth = Math.max(viewportWidth, 1);
  const reservedChatWidth = minChatWidth + gutterWidth;
  const maxByViewport = Math.max(
    minStreamPercent,
    ((availableWidth - reservedChatWidth) / availableWidth) * 100
  );
  return Math.min(requestedPercent, maxStreamPercent, maxByViewport);
};
