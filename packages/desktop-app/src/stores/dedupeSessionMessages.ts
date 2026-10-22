import type { SessionMessage } from '@aglit-ai/types';

export const getExplicitMessageId = (message: SessionMessage): string =>
  typeof (message as { id?: unknown }).id === 'string'
    ? ((message as { id?: string }).id ?? '').trim()
    : '';

/** Queued user sends persist their original composer identity in metadata. */
export const getSessionMessageClientId = (message: SessionMessage): string => {
  const direct = message.clientMessageId?.trim();
  if (direct) return direct;
  const persisted = message.role === 'user' ? message.metadata?.clientMessageId : undefined;
  return typeof persisted === 'string' ? persisted.trim() : '';
};

export const getMessageIdentityKeys = (message: SessionMessage): string[] => {
  const keys: string[] = [];
  const explicitId = getExplicitMessageId(message);
  const clientMessageId = getSessionMessageClientId(message);
  const toolUseId = message.toolUseId?.trim() ?? '';
  if (explicitId) keys.push(`id:${explicitId}`);
  const persistedId = message.metadata?.messageId;
  if (typeof persistedId === 'string' && persistedId.trim()) keys.push(`id:${persistedId.trim()}`);
  if (clientMessageId) keys.push(`client:${clientMessageId}`);
  if (toolUseId) keys.push(`tool:${toolUseId}`);
  return keys;
};

/** Stream replay and history describe the same row even when presentation changes.
 * Legacy events without identity may match only the exact persisted occurrence;
 * identical answers in later turns must remain separate rows.
 */
export const isSameSessionMessage = (left: SessionMessage, right: SessionMessage): boolean => {
  if (left.role !== right.role) return false;
  const leftKeys = getMessageIdentityKeys(left);
  const rightKeys = getMessageIdentityKeys(right);
  if (leftKeys.some(key => rightKeys.includes(key))) return true;
  if (leftKeys.length && rightKeys.length) return false;
  if (left.content !== right.content) return false;
  if (left.messageType && right.messageType && left.messageType !== right.messageType) return false;
  const leftAuthor = left.metadata?.author?.id;
  const rightAuthor = right.metadata?.author?.id;
  if (leftAuthor && rightAuthor && leftAuthor !== rightAuthor) return false;
  const leftTime = new Date(left.timestamp).getTime();
  const rightTime = new Date(right.timestamp).getTime();
  return Number.isFinite(leftTime) && leftTime === rightTime;
};

export const dedupeSessionMessages = (
  messages: SessionMessage[],
  mergeDuplicate: (existing: SessionMessage, incoming: SessionMessage) => SessionMessage
): SessionMessage[] => {
  const parents = messages.map((_, index) => index);
  const find = (index: number): number => {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]!]!;
      index = parents[index]!;
    }
    return index;
  };
  const union = (left: number, right: number) => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parents[rightRoot] = leftRoot;
  };
  const indexByIdentity = new Map<string, number>();
  messages.forEach((message, index) => {
    getMessageIdentityKeys(message).forEach(identity => {
      const existingIndex = indexByIdentity.get(identity);
      if (existingIndex === undefined) indexByIdentity.set(identity, index);
      else union(existingIndex, index);
    });
  });

  const mergedByRoot = new Map<number, SessionMessage>();
  const orderedRoots: number[] = [];
  messages.forEach((message, index) => {
    const root = find(index);
    const existing = mergedByRoot.get(root);
    if (existing) mergedByRoot.set(root, mergeDuplicate(existing, message));
    else {
      mergedByRoot.set(root, message);
      orderedRoots.push(root);
    }
  });
  return orderedRoots.map(root => mergedByRoot.get(root)!);
};
