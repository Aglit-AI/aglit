import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

/**
 * A NAT'd VM guest's TURN listener (guest:3478) is unreachable from viewers.
 * Aglit Host forwards TCP from the physical host's LAN and tailnet addresses to
 * it and records those endpoints here. The guest still issues every credential;
 * this only adds the host-side ways to reach the same TURN server.
 */
const HOST_MEDIA_RELAY_FILE = path.join(os.homedir(), '.aglit-ai', 'host-media-relay.json');

export function readHostMediaRelayTurnUrls(now = Date.now()): string[] {
  try {
    const stat = fs.statSync(HOST_MEDIA_RELAY_FILE);
    if (!stat.isFile() || stat.size > 4096) return [];
    const value = JSON.parse(fs.readFileSync(HOST_MEDIA_RELAY_FILE, 'utf8')) as Record<string, unknown>;
    if (value?.version !== 1 || typeof value.expiresAt !== 'number' || value.expiresAt <= now ||
      !Array.isArray(value.endpoints)) return [];
    return value.endpoints
      .filter((endpoint): endpoint is {address: string; port: number} => {
        const {address, port} = (endpoint ?? {}) as {address?: unknown; port?: unknown};
        return typeof address === 'string' && net.isIPv4(address) &&
          typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65_535;
      })
      .slice(0, 8)
      .map(({address, port}) => `turn:${address}:${port}?transport=tcp`);
  } catch {
    return [];
  }
}
