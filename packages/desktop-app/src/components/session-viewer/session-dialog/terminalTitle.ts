export const resolveTerminalTitle = (
  snapshotTitle: string | null | undefined,
  canonicalTerminalSuffix: string | null,
  metadataTerminalStreamId: string | null
): string => {
  const persistedStreamTitle =
    typeof snapshotTitle === 'string' && snapshotTitle.trim().length > 0
      ? snapshotTitle.trim()
      : null;

  const normalizedSuffix =
    typeof canonicalTerminalSuffix === 'string' && canonicalTerminalSuffix.trim().length > 0
      ? canonicalTerminalSuffix.trim()
      : null;

  const normalizedMetadataId =
    typeof metadataTerminalStreamId === 'string' && metadataTerminalStreamId.trim().length > 0
      ? metadataTerminalStreamId.trim()
      : null;

  return (
    persistedStreamTitle ?? normalizedSuffix ?? normalizedMetadataId ?? 'Terminal'
  );
};
