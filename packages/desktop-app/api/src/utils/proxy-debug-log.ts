import * as fs from 'fs';

// Shared diagnostic trace at /tmp/aglit-proxy-debug.log. It used to grow without
// bound on every device (231 MB on Mike after four weeks). Rotate to one .1 file
// at 8 MiB, so the trace stays under about 16 MiB, and keep it private to the user.
const PROXY_DEBUG_LOG = '/tmp/aglit-proxy-debug.log';
const PROXY_DEBUG_LOG_MAX_BYTES = 8 * 1024 * 1024;
const PROXY_DEBUG_LOG_CHECK_MS = 60_000;
let proxyDebugLogCheckedAt = 0;

export function appendProxyDebugLog(event: string, payload: Record<string, unknown>): void {
  try {
    const now = Date.now();
    if (now - proxyDebugLogCheckedAt >= PROXY_DEBUG_LOG_CHECK_MS) {
      proxyDebugLogCheckedAt = now;
      const stat = fs.lstatSync(PROXY_DEBUG_LOG, { throwIfNoEntry: false });
      if (stat?.isFile() && stat.size > PROXY_DEBUG_LOG_MAX_BYTES) {
        fs.renameSync(PROXY_DEBUG_LOG, PROXY_DEBUG_LOG + '.1');
      }
    }
    fs.appendFileSync(PROXY_DEBUG_LOG, `${new Date().toISOString()} ${event} ${JSON.stringify(payload)}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch {}
}
