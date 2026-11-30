const CHAT_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export const chatDraftStorageKey = (sessionId: string, employeeId: string, deviceId?: string | null): string =>
  `aglit:chat-draft:v2:${JSON.stringify([employeeId, deviceId ?? null, sessionId])}`;

export const decodeSessionDraft = (value: string | null, now = Date.now()): string | null => {
  if (!value) return null;
  try {
    const draft = JSON.parse(value);
    return typeof draft?.message === 'string' && Number.isFinite(draft.expiresAt) &&
      draft.expiresAt > now ? draft.message : null;
  } catch {
    return null;
  }
};

export const encodeSessionDraft = (message: string, now = Date.now()): string =>
  message ? JSON.stringify({ message, expiresAt: now + CHAT_DRAFT_TTL_MS }) : '';

export const writeSessionDraft = (storage: Pick<Storage, 'setItem' | 'removeItem'> | null, key: string, stored: string): void => {
  if (stored) storage?.setItem(key, stored);
  else storage?.removeItem(key);
};
