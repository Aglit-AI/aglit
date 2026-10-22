/** Only localhost runtime-published endpoints may override the stable SDK target. */
export const readPublishedMcpHttpPort = (config: unknown): string | null => {
  if (!config || typeof config !== 'object') return null;
  const value = (config as { httpBaseUrl?: unknown }).httpBaseUrl;
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
      url.pathname === '/' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      /^\d+$/.test(url.port)
      ? url.port
      : null;
  } catch {
    return null;
  }
};

/** Remote-access health alone does not establish that localhost SDK routes are mounted. */
export const isMcpHttpHealthReady = (status: number | undefined, health: unknown): boolean => {
  if (status !== 200 || !health || typeof health !== 'object') return false;
  const record = health as {
    status?: unknown;
    server?: unknown;
    mcpServer?: unknown;
    mode?: unknown;
    services?: unknown;
    localGuestSafe?: unknown;
    activeGenerationId?: unknown;
    generationHealth?: { mainOk?: unknown; mainGenerationId?: unknown };
  };
  if (record.server === 'deploy-supervisor' || record.server === 'deploy-supervisor-canary') {
    // A degraded active generation remains routable through the stable supervisor.
    // Fresh enrolled guests must run their real provider/tool checks before
    // setup can be qualified. The supervisor independently binds this safe
    // local API to the selected generation; release readiness stays pending.
    const pendingLocalSetup = record.status === 'starting' && record.localGuestSafe === true &&
      typeof record.activeGenerationId === 'string' && record.activeGenerationId.trim().length > 0 &&
      record.generationHealth?.mainOk === true &&
      record.generationHealth.mainGenerationId === record.activeGenerationId;
    return record.status === 'ok' || record.status === 'degraded' || pendingLocalSetup;
  }
  const services = Array.isArray(record.services) ? record.services : [];
  const standaloneSdkReady =
    record.mode === 'standalone' &&
    ['agents', 'chat', 'tools'].every(service => services.includes(service));
  return (
    record.status === 'ok' &&
    record.server !== 'remote-access' &&
    (record.mcpServer === 'running' || standaloneSdkReady)
  );
};
