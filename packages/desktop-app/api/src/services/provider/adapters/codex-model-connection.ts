/** Select exactly one configured transport. Missing local configuration cannot select a public account. */
export function resolveCodexModelConnection(env: Record<string, string | undefined>) {
  const localToken = env.AGLIT_PROXY_DUMMY_TOKEN?.trim();
  const localUrl = env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL?.trim();
  const local = env.AGLIT_PREFER_LOCAL_MODEL_PROXY === '1' || Boolean(localToken || localUrl);
  const token = local ? localToken : env.AGLIT_PUBLIC_API_ACCESS_TOKEN?.trim();
  const baseUrl = local ? localUrl : env.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL?.trim();
  if (!token || !baseUrl) {
    throw new Error('Selected Codex model connection is unavailable. Reconnect it or explicitly select another connection.');
  }
  return { local, token, baseUrl };
}
