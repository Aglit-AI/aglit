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

  // Managed devices can still be on a bundled Codex runtime that rejects gpt-5.5.
  if (trimmed === 'gpt-5.5') {
    return 'gpt-5.4';
  }

  return trimmed;
};
