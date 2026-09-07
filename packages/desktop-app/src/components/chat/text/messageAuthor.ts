/** Read backend presentation metadata without inferring identity from text or route IDs. */
export const getMessageAuthor = (message: { metadata?: Record<string, unknown> }) => {
  const value = message.metadata?.author;
  if (!value || typeof value !== 'object') return null;
  const author = value as Record<string, unknown>;
  if (
    author.kind !== 'agent' ||
    typeof author.id !== 'string' ||
    !author.id.trim() ||
    typeof author.displayName !== 'string' ||
    !author.displayName.trim()
  )
    return null;
  return {
    id: author.id,
    displayName: author.displayName,
    role: typeof author.role === 'string' ? author.role : undefined,
  };
};
