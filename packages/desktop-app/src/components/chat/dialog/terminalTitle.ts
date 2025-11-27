export const resolveTerminalTitle = (
  canonicalTerminalSuffix: string | null,
  metadataTerminalStreamId: string | null
): string => {
  const normalizedSuffix =
    typeof canonicalTerminalSuffix === 'string' && canonicalTerminalSuffix.trim().length > 0
      ? canonicalTerminalSuffix.trim()
      : null;

  const normalizedMetadataId =
    typeof metadataTerminalStreamId === 'string' && metadataTerminalStreamId.trim().length > 0
      ? metadataTerminalStreamId.trim()
      : null;

  return normalizedSuffix ?? normalizedMetadataId ?? 'Terminal';
};
