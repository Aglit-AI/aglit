'use strict';

// Forward only the aggregate produced by localKvUsageMiddleware. Worker stdout
// can also contain private request data and must never be forwarded wholesale.
const marker = '[LocalKvUsage] ';
function parseKvUsage(line, allowedBindings) {
  if (!line.startsWith(marker) || line.length > 16384) return null;
  try {
    const {worker, startMs, endMs, operations} = JSON.parse(line.slice(marker.length));
    if (!['public-api', 'notification-capabilities'].includes(worker) ||
        !Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) ||
        startMs < 0 || endMs <= startMs || !operations || typeof operations !== 'object' ||
        Array.isArray(operations)) return null;
    const entries = Object.entries(operations);
    if (!entries.length || entries.some(([key, count]) => {
      const match = /^([A-Z][A-Z0-9_]{0,69})\/(read|write|list|delete)$/.exec(key);
      return !match || (allowedBindings && !allowedBindings.has(match[1])) ||
        !Number.isSafeInteger(count) || count < 0;
    })) return null;
    return {worker, startMs, endMs, operations};
  } catch { return null; }
}
module.exports = {marker, parseKvUsage};
