import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { RemoteSessionLocation } from '@aglit-ai/types';

type TailnetDevice = NonNullable<RemoteSessionLocation['tailnetDevice']>;

const CLI_CANDIDATES =
  process.platform === 'darwin'
    ? ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale']
    : process.platform === 'win32'
      ? ['C:\\Program Files\\Tailscale\\tailscale.exe']
      : ['/usr/bin/tailscale', '/usr/local/bin/tailscale'];
const CACHE_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; device: TailnetDevice | null }>();

const clip = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return trimmed ? Array.from(trimmed).slice(0, max).join('') : null;
};

function whois(address: string): Promise<TailnetDevice | null> {
  const cli = CLI_CANDIDATES.find(path => existsSync(path));
  if (!cli) return Promise.resolve(null);
  return new Promise(resolve => {
    execFile(cli, ['whois', '--json', address], { timeout: 3000, maxBuffer: 256 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) return resolve(null);
        try {
          const parsed = JSON.parse(stdout) as {
            Node?: { ComputedName?: unknown; Tags?: unknown; Hostinfo?: { Hostname?: unknown; OS?: unknown } };
            UserProfile?: { DisplayName?: unknown };
          };
          const name = clip(parsed.Node?.Hostinfo?.Hostname, 80) ?? clip(parsed.Node?.ComputedName, 80);
          const tagged = Array.isArray(parsed.Node?.Tags) && parsed.Node.Tags.length > 0;
          resolve(name ? {
            name,
            os: clip(parsed.Node?.Hostinfo?.OS, 32),
            owner: tagged ? null : clip(parsed.UserProfile?.DisplayName, 80),
          } : null);
        } catch {
          resolve(null);
        }
      });
  });
}

/**
 * Names the tailnet device a sign-in came from ("Allen's MacBook Air"), asking this computer's
 * own Tailscale client. Without Tailscale here, or for an address outside this tailnet, the
 * location is returned unchanged.
 */
export async function withTailnetRequester(
  location: RemoteSessionLocation | null
): Promise<RemoteSessionLocation | null> {
  const address = location?.tailnetAddress;
  if (!location || !address) return location;
  const cached = cache.get(address);
  let device = cached && Date.now() - cached.at < CACHE_MS ? cached.device : undefined;
  if (device === undefined) {
    device = await whois(address);
    cache.set(address, { at: Date.now(), device });
  }
  return device ? { ...location, tailnetDevice: device } : location;
}
