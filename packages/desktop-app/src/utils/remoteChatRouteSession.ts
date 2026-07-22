import { matchRemoteRoute } from '../config/remote-route-paths';

const normalizeSessionId = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

export const getConcreteRemoteChatSessionId = (pathname: string): string | null => {
  const route = matchRemoteRoute(pathname);
  return route.page === 'chat' ? normalizeSessionId(route.sessionId) : null;
};

export const resolveRemoteChatSessionId = (params: {
  pathname: string;
  storedSessionId?: string | null;
  querySessionId?: string | null;
}): string | null =>
  getConcreteRemoteChatSessionId(params.pathname) ??
  normalizeSessionId(params.storedSessionId) ??
  normalizeSessionId(params.querySessionId);

export const conflictsWithConcreteRemoteChatSession = (
  pathname: string,
  nextSessionId: string | null
): boolean => {
  const concreteSessionId = getConcreteRemoteChatSessionId(pathname);
  const normalizedNextSessionId = normalizeSessionId(nextSessionId);
  return Boolean(
    concreteSessionId && normalizedNextSessionId && concreteSessionId !== normalizedNextSessionId
  );
};
