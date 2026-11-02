/** Native broker only. Public UI auth is never an inference credential. */
export function resolveCodexModelConnection(env: Record<string, string | undefined>) {
  const token = env.AGLIT_PROXY_DUMMY_TOKEN?.trim();
  const baseUrl = env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL?.trim();
  if (!token || !baseUrl) throw new Error('Selected model connection is unavailable. Reconnect the selected provider.');
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.search || url.hash)
    throw new Error('Native model connection required');
  return { local: true, token, baseUrl };
}
