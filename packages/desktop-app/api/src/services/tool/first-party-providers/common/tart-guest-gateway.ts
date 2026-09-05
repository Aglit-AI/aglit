import { spawnSync } from 'child_process';

const TART_VMNET_GATEWAY_RE = /^192\.168\.(?:2|64)\.1$/;

export const isTartVmnetGateway = (host: string | null | undefined): boolean =>
  TART_VMNET_GATEWAY_RE.test(String(host || ''));

export const discoverGuestDefaultGateway = (): string | null => {
  if (process.platform !== 'darwin') {
    return null;
  }
  const result = spawnSync('/sbin/route', ['-n', 'get', 'default'], {
    encoding: 'utf8',
    timeout: 2000,
  });
  if (result.status !== 0) {
    return null;
  }
  const match = /gateway:\s+(\S+)/.exec(result.stdout || '');
  const gateway = match?.[1]?.trim() || '';
  return gateway || null;
};

export const rewriteTartGuestBridgeUrl = (
  url: string,
  liveGateway: string | null = discoverGuestDefaultGateway()
): string => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (!isTartVmnetGateway(parsed.hostname)) {
    return url;
  }
  if (!liveGateway || liveGateway === parsed.hostname || !isTartVmnetGateway(liveGateway)) {
    return url;
  }
  parsed.hostname = liveGateway;
  return parsed.toString().replace(/\/$/, '');
};
