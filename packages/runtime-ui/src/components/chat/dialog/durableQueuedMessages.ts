const STORAGE_KEY = 'aglit:queued-message-outbox:v1';

export type DurableQueuedMessage = {
  sessionId: string;
  employeeId: string | null;
  clientMessageId: string;
  message: string;
  createdAt: number;
};

const readAll = (): DurableQueuedMessage[] => {
  if (typeof window === 'undefined') return [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter(
          (item): item is DurableQueuedMessage =>
            item &&
            typeof item.sessionId === 'string' &&
            typeof item.clientMessageId === 'string' &&
            typeof item.message === 'string' &&
            typeof item.createdAt === 'number'
        )
      : [];
  } catch {
    return [];
  }
};

const writeAll = (messages: DurableQueuedMessage[]) => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(messages));
  } catch {
    // A full or disabled localStorage must not prevent normal message delivery.
  }
};

export const persistQueuedMessage = (message: DurableQueuedMessage) => {
  const existing = readAll().filter(item => item.clientMessageId !== message.clientMessageId);
  writeAll([...existing, message]);
};

export const removePersistedQueuedMessage = (clientMessageId: string) => {
  writeAll(readAll().filter(item => item.clientMessageId !== clientMessageId));
};

export const getPersistedQueuedMessages = (sessionId: string): DurableQueuedMessage[] =>
  readAll()
    .filter(item => item.sessionId === sessionId)
    .sort((a, b) => a.createdAt - b.createdAt);
