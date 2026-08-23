export const shouldFillParentTerminalOverlay = ({
  embedded,
}: {
  embedded?: boolean;
  isPublicLayout?: boolean;
  useUniversalWindowedSizing?: boolean;
}): boolean => embedded === true;
