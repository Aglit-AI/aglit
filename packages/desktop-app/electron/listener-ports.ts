import net from 'node:net';

/** These listeners are planned before they bind; an auxiliary server must not take them. */
export function runtimeListenerPorts(env: NodeJS.ProcessEnv): Set<number> {
  const ports = new Set<number>([49117, 49118]);
  for (const name of [
    'SERVER_PORT',
    'REMOTE_ACCESS_SERVER_PORT',
    'REMOTE_CHAT_PORT',
    'REMOTE_WEBHOOK_PORT',
    'ELECTRON_BRIDGE_PORT',
    'AGLIT_RUNTIME_SUPERVISOR_PORT',
    'AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT',
  ]) {
    const value = env[name];
    if (value && /^\d+$/.test(value)) {
      const port = Number(value);
      if (port > 0 && port <= 65535) ports.add(port);
    }
  }
  return ports;
}

export function isPortAvailable(port: number, host: string): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => server.close(() => resolve(true)));
    server.listen(port, host === '0.0.0.0' ? '127.0.0.1' : host);
  });
}

export async function findAvailablePort(
  startPort: number,
  host: string,
  maxAttempts = 20,
  reservedPorts: ReadonlySet<number> = new Set()
): Promise<number> {
  for (let port = startPort; port < startPort + maxAttempts && port <= 65535; port++) {
    if (!reservedPorts.has(port) && (await isPortAvailable(port, host))) return port;
  }
  throw new Error(
    `No available port in ${startPort}..${Math.min(65535, startPort + maxAttempts - 1)}`
  );
}
