const toNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
};

export const browserFileSelectResultLooksSuccessful = (
  uploadResult: Record<string, unknown> | null | undefined,
  expectedFileName?: string | null
): boolean => {
  if (!uploadResult || typeof uploadResult !== 'object') return false;
  if (uploadResult.isError === true) return false;

  const verify =
    uploadResult.verify && typeof uploadResult.verify === 'object'
      ? (uploadResult.verify as Record<string, unknown>)
      : null;
  if (verify) {
    if (verify.matchesExpected === true) return true;
    if (typeof verify.fileCount === 'number' && verify.fileCount > 0) return true;
  }

  const action = toNonEmptyString(uploadResult.action)?.toLowerCase();
  if (action !== 'set_file') {
    return false;
  }

  const selectedName = toNonEmptyString(uploadResult.fileName);
  const selectedPath = toNonEmptyString(uploadResult.filePath);
  const expected = toNonEmptyString(expectedFileName);
  if (expected) {
    return selectedName === expected || selectedPath?.endsWith(`/${expected}`) === true;
  }

  return !!(selectedName || selectedPath);
};
