/** Explicit runtime routing must not fall through to another running employee/app. */
export function googleOauthBaseUrls(env: NodeJS.ProcessEnv = process.env): string[] {
  // SDK traffic uses the remote/MCP listener. OAuth routes live on the main listener.
  const mainPort =
    env.AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT || env.AGLIT_SERVER_PORT || env.SERVER_PORT;
  if (mainPort && (!/^\d+$/.test(mainPort) || Number(mainPort) < 1 || Number(mainPort) > 65535)) {
    throw new Error('Invalid Google OAuth service port.');
  }
  const configured = [
    env.AGLIT_OAUTH_BASE_URL,
    mainPort ? `http://127.0.0.1:${mainPort}` : undefined,
    env.AGLIT_API_URL,
    env.AGLIT_SDK_HTTP_BASE_URL,
  ].find(value => value?.trim());
  if (configured) {
    const url = new URL(configured.trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('Invalid Google OAuth service endpoint.');
    }
    return [url.origin];
  }
  const port = env.AGLIT_SERVER_PORT || env.SERVER_PORT;
  if (port) {
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
      throw new Error('Invalid Google OAuth service port.');
    }
    return [`http://127.0.0.1:${port}`];
  }
  return ['http://localhost:49217', 'http://localhost:49117'];
}
