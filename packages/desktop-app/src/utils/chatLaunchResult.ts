import { getChatAPI } from '../api/chat-api';
import { getRemoteScopedReferenceIdFromUrl } from './remoteScopedNavigation';

export const getChatLaunchSessionId = (result: unknown): string | null => {
  const candidates = [
    (result as any)?.sessionId,
    (result as any)?.data?.sessionId,
    (result as any)?.raw?._meta?.sessionId,
    (result as any)?._meta?.sessionId,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }

  return null;
};

export const getChatLaunchError = (result: unknown, fallback: string): string => {
  const candidate =
    (result as any)?.error ??
    (result as any)?.raw?.content?.[0]?.text ??
    (result as any)?.raw?.error?.message;
  return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate : fallback;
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
