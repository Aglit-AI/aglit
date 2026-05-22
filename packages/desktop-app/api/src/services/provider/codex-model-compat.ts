export const normalizeCodexCompatibleModel = (
  provider: string | undefined | null,
  model: string | null | undefined
): string | null => {
  if (typeof model !== 'string') {
    return model ?? null;
  }
  if (provider !== 'codex') {
    return model;
  }

  const trimmed = model.trim();
  if (!trimmed) {
    return null;
  }

  return trimmed;
};
