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
  if (clientMessageId) keys.push(`client:${clientMessageId}`);
  if (toolUseId) keys.push(`tool:${toolUseId}`);
  return keys;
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
