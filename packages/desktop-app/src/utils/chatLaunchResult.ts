import { getChatAPI } from '../api/chat-api';
import { getRemoteScopedReferenceIdFromUrl } from './remoteScopedNavigation';

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const readNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export const getChatLaunchSessionId = (result: unknown): string | null => {
  const top = asRecord(result);
  const data = asRecord(top?.data);
  const raw = asRecord(top?.raw);
  const rawMeta = asRecord(raw?._meta);
  const meta = asRecord(top?._meta);
  const candidates = [
    top?.sessionId,
    data?.sessionId,
    rawMeta?.sessionId,
    meta?.sessionId,
  ];

  for (const candidate of candidates) {
    const parsed = readNonEmptyString(candidate);
    if (parsed) {
      return parsed;
    }
  }

  return null;
};

export const getChatLaunchError = (result: unknown, fallback: string): string => {
  const top = asRecord(result);
  const raw = asRecord(top?.raw);
  const rawError = asRecord(raw?.error);
  const rawContent = Array.isArray(raw?.content) ? raw.content : null;
  const firstContent = rawContent ? asRecord(rawContent[0]) : null;
  const candidate = top?.error ?? firstContent?.text ?? rawError?.message;
  return readNonEmptyString(candidate) ?? fallback;
};

export const resolveLatestChatSessionId = async (
  agentId?: string | null
): Promise<string | null> => {
  const aglitReferenceId = getRemoteScopedReferenceIdFromUrl();
  const query = new URLSearchParams({
    limit: '1',
    ...(agentId ? { agentId } : {}),
    ...(aglitReferenceId ? { aglitReferenceId } : {}),
  });
  const data = await getChatAPI().fetchJson<{
    summaries?: Array<{ id?: string }>;
    conversations?: Array<{ id?: string }>;
    chats?: Array<{ id?: string }>;
  }>('GET', `/chats?${query.toString()}`);

  const items = Array.isArray(data?.summaries)
    ? data.summaries
    : Array.isArray(data?.conversations)
      ? data.conversations
      : Array.isArray(data?.chats)
        ? data.chats
        : [];
  const sessionId = items[0]?.id;
  return typeof sessionId === 'string' && sessionId.trim().length > 0 ? sessionId.trim() : null;
};
