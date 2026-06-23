export const normalizeConversationPreviewText = (value: string | null): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  const normalized = trimmed.replace(/[\s:_-]+/g, ' ').trim().toLowerCase();
  if (!trimmed || normalized === 'default' || normalized === 'message default') {
    return null;
  }
  return trimmed;
};
