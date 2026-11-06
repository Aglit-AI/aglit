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
  nextSessionId: string | null,
  routedSessionId?: string | null,
  mountedSessionId?: string | null
): boolean => {
  // The pathname normally owns scoped chat identity. During bootstrap, however, a stale dialog
  // update can race after another effect has already flattened the URL to `/chats`. Preserve the
  // last explicitly routed store session in that narrow window; a deliberate route change updates
  // the store first and therefore still wins.
  const concreteSessionId =
    getConcreteRemoteChatSessionId(pathname) ??
    normalizeSessionId(mountedSessionId) ??
    normalizeSessionId(routedSessionId);
  const normalizedNextSessionId = normalizeSessionId(nextSessionId);
  return Boolean(
    concreteSessionId && normalizedNextSessionId && concreteSessionId !== normalizedNextSessionId
  );
};

// A concrete chat may belong to the root assistant. Treating its explicit
// agent as a new-chat default substitutes the employee's primary assistant.
export const normalizeExplicitRemoteEmployeeId = (
  value: string | null | undefined,
  preserveRoot = false
): string | null => {
  const employeeId = typeof value === 'string' ? value.trim() : '';
  return employeeId && (preserveRoot || employeeId !== 'root-agent') ? employeeId : null;
};
