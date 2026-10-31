type NullableString = string | null | undefined;

const normalizeCandidate = (value: NullableString): string | null => {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const resolveTerminalTitle = (
  persistedSnapshotTitle: NullableString,
  canonicalTerminalSuffix: NullableString,
  metadataTerminalStreamId: NullableString
): string => {
  const normalizedPersisted = normalizeCandidate(persistedSnapshotTitle);
  const normalizedSuffix = normalizeCandidate(canonicalTerminalSuffix);
  const normalizedMetadataId = normalizeCandidate(metadataTerminalStreamId);

  return normalizedPersisted ?? normalizedSuffix ?? normalizedMetadataId ?? 'Terminal';
};
