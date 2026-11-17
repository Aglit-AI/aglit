import type { SessionMessage } from '@aglit-ai/types';

export const getExplicitMessageId = (message: SessionMessage): string =>
  typeof (message as { id?: unknown }).id === 'string'
    ? ((message as { id?: string }).id ?? '').trim()
    : '';

export const getMessageIdentityKeys = (message: SessionMessage): string[] => {
  const keys: string[] = [];
  const explicitId = getExplicitMessageId(message);
  const clientMessageId = message.clientMessageId?.trim() ?? '';
  const toolUseId = message.toolUseId?.trim() ?? '';
  if (explicitId) keys.push(`id:${explicitId}`);
  const persistedId = message.metadata?.messageId;
  if (typeof persistedId === 'string' && persistedId.trim()) keys.push(`id:${persistedId.trim()}`);
  if (clientMessageId) keys.push(`client:${clientMessageId}`);
  // Persisted message_added events carry the canonical send receipt in metadata;
  // history hydration promotes that same ID to clientMessageId later.
  const persistedClientId = message.metadata?.clientMessageId;
  if (typeof persistedClientId === 'string' && persistedClientId.trim())
    keys.push(`client:${persistedClientId.trim()}`);
  if (toolUseId) keys.push(`tool:${toolUseId}`);
  // Live delivery and canonical history can use different receipt IDs and
  // timestamps for the same provider item. Scope the alias to its turn/thread
  // so repeated answers and items from other conversations remain distinct.
  const provider = message.metadata;
  const providerIds = [
    provider?.providerThreadId ?? provider?.nativeThreadId,
    provider?.providerTurnId ?? provider?.nativeTurnId,
    provider?.providerItemId ?? provider?.nativeItemId,
  ];
  if (providerIds.every(value => typeof value === 'string' && value.trim())) {
    keys.push(`provider:${JSON.stringify(providerIds.map(value => (value as string).trim()))}`);
  }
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
      const scopedIdentity = `${message.role}:${identity}`;
      const existingIndex = indexByIdentity.get(scopedIdentity);
      if (existingIndex === undefined) indexByIdentity.set(scopedIdentity, index);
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
  // Apply the same exact-occurrence fallback as live delivery after resolving
  // explicit aliases. Never union through a legacy row: it must not bridge two
  // distinct provider items that happen to share their text and timestamp.
  const result: SessionMessage[] = [];
  const indicesByOccurrence = new Map<string, number[]>();
  for (const root of orderedRoots) {
    const message = mergedByRoot.get(root)!;
    const occurrence = JSON.stringify([
      message.role,
      new Date(message.timestamp).getTime(),
      message.content,
    ]);
    const candidates = indicesByOccurrence.get(occurrence) ?? [];
    const duplicateIndex = candidates.find(index => isSameSessionMessage(result[index]!, message));
    if (duplicateIndex !== undefined) {
      result[duplicateIndex] = mergeDuplicate(result[duplicateIndex]!, message);
    } else {
      candidates.push(result.length);
      indicesByOccurrence.set(occurrence, candidates);
      result.push(message);
    }
  }
  return result;
};
