import net from 'node:net';
import { findAvailablePort, runtimeListenerPorts } from './listener-ports';

describe('listener port ownership', () => {
  it('skips a planned runtime API port even before that API starts listening', async () => {
    const server = net.createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as net.AddressInfo).port;
    await new Promise<void>(resolve => server.close(() => resolve()));
    const reserved = runtimeListenerPorts({ SERVER_PORT: String(port) });
    const selected = await findAvailablePort(port, '127.0.0.1', 20, reserved);
    expect(selected).toBeGreaterThan(port);
    expect(reserved.has(selected)).toBe(false);
  });
  it('fails instead of returning an occupied port', async () => {
    const server = net.createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const port = (server.address() as net.AddressInfo).port;
      await expect(findAvailablePort(port, '127.0.0.1', 1)).rejects.toThrow('No available port');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
  it('includes every planned generation and supervisor listener', () => {
    expect([
      ...runtimeListenerPorts({
        SERVER_PORT: '49217',
        REMOTE_ACCESS_SERVER_PORT: '49218',
        REMOTE_CHAT_PORT: '49219',
        REMOTE_WEBHOOK_PORT: '49220',
        ELECTRON_BRIDGE_PORT: '49221',
        AGLIT_RUNTIME_SUPERVISOR_PORT: '55217',
        AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT: '55218',
      }),
    ]).toEqual(
      expect.arrayContaining([49117, 49118, 49217, 49218, 49219, 49220, 49221, 55217, 55218])
    );
  });
});
