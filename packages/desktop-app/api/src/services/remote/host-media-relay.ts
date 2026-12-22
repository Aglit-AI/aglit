import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

/**
 * A NAT'd VM guest's TURN listener (guest:3478) is unreachable from viewers.
 * While a stream session is set up or running, the guest asks Aglit Host for an
 * on-demand TCP forwarder on the physical host's private LAN and tailnet
 * addresses. Host answers with a record of those endpoints. The guest still
 * issues and verifies every TURN credential; Host only moves bytes.
 *
 * Files in ~/.aglit-ai, all owned by this user and mode 0600:
 * - host-media-relay-host: exists only while Host is watching this guest.
 * - host-media-relay-demand.json: written here; {version, since, activeUntil}.
 * - host-media-relay.json: written by Host; {version, demandSince, endpoints, expiresAt}.
 */
const DIRECTORY = path.join(os.homedir(), '.aglit-ai');
const HOST_MARKER = path.join(DIRECTORY, 'host-media-relay-host');
const DEMAND_FILE = path.join(DIRECTORY, 'host-media-relay-demand.json');
const RECORD_FILE = path.join(DIRECTORY, 'host-media-relay.json');
const DEMAND_VALIDITY_MS = 60_000;
const MAX_RECORD_AHEAD_MS = 10 * 60_000;
const MAX_FILE_BYTES = 4096;

let demandSince: number | null = null;

const ipv4Value = (ip: string) => ip.split('.').reduce((sum, part) => sum * 256 + Number(part), 0);
const inRange = (address: string, base: string, bits: number): boolean => {
  const mask = (~0 << (32 - bits)) >>> 0;
  return ((ipv4Value(address) & mask) >>> 0) === ((ipv4Value(base) & mask) >>> 0);
};
// Only RFC 1918 private and tailnet (100.64/10) IPv4 addresses are ever advertised.
const isRelayAddress = (address: string): boolean =>
  net.isIPv4(address) && (inRange(address, '10.0.0.0', 8) || inRange(address, '172.16.0.0', 12) ||
    inRange(address, '192.168.0.0', 16) || inRange(address, '100.64.0.0', 10));

/** Reads a file only if it is a regular file owned by this user, mode 0600 and small. */
function readOwnedPrivateFile(file: string): string | null {
  try {
    const stat = fs.lstatSync(file);
    const uid = typeof process.getuid === 'function' ? process.getuid() : os.userInfo().uid;
    if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o777) !== 0o600 || stat.size > MAX_FILE_BYTES) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** True only while Aglit Host is watching this guest. */
export function hostMediaRelayAvailable(): boolean {
  return process.platform === 'darwin' && readOwnedPrivateFile(HOST_MARKER) !== null;
}

function writePrivate(file: string, value: unknown): void {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value), {mode: 0o600});
  fs.chmodSync(temporary, 0o600);
  fs.renameSync(temporary, file);
}

/** Keeps (active) or ends the guest's request for the Host relay. */
export function setHostMediaRelayDemand(active: boolean): void {
  try {
    if (!active) {
      if (demandSince === null) return;
      demandSince = null;
      fs.rmSync(DEMAND_FILE, {force: true});
      return;
    }
    if (!hostMediaRelayAvailable()) return;
    fs.mkdirSync(DIRECTORY, {recursive: true, mode: 0o700});
    demandSince ??= Date.now();
    writePrivate(DEMAND_FILE, {version: 1, since: demandSince, activeUntil: Date.now() + DEMAND_VALIDITY_MS});
  } catch {
    // Streams keep their other ICE routes.
  }
}

export function readHostMediaRelayTurnUrls(now = Date.now()): string[] {
  const text = demandSince === null ? null : readOwnedPrivateFile(RECORD_FILE);
  if (!text) return [];
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    if (value?.version !== 1 || value.demandSince !== demandSince || typeof value.expiresAt !== 'number' ||
      value.expiresAt <= now || value.expiresAt > now + MAX_RECORD_AHEAD_MS || !Array.isArray(value.endpoints)) return [];
    return value.endpoints
      .filter((endpoint): endpoint is {address: string; port: number} => {
        const {address, port} = (endpoint ?? {}) as {address?: unknown; port?: unknown};
        return typeof address === 'string' && isRelayAddress(address) &&
          typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65_535;
      })
      .slice(0, 8)
      .map(({address, port}) => `turn:${address}:${port}?transport=tcp`);
  } catch {
    return [];
  }
}

/** Waits briefly for Host to open its listeners for the current demand. */
export async function waitForHostMediaRelayTurnUrls(timeoutMs: number): Promise<string[]> {
  if (demandSince === null || !hostMediaRelayAvailable()) return [];
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const urls = readHostMediaRelayTurnUrls();
    if (urls.length || Date.now() >= deadline) return urls;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}
