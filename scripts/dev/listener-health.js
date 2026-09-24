'use strict';

const http = require('http');

// One shared localhost dev stack. Several agents may probe it. Only the stack
// owner recycles a worker that accepts connections and never answers. A probe
// must not kill a process: callers decide, and they must identify the owner by
// its lock rather than by whoever happens to hold the port.

const HEALTHY = 'healthy';
const WEDGED = 'wedged';
const DOWN = 'down';

function probeListener({
  host = '127.0.0.1',
  port,
  path = '/health',
  timeoutMs = 2500,
  requestImpl = http.request,
} = {}) {
  return new Promise(resolve => {
    if (!Number.isFinite(Number(port)) || Number(port) <= 0) {
      resolve({ state: DOWN, statusCode: 0 });
      return;
    }

    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    let request;
    try {
      request = requestImpl(
        {
          host,
          port: Number(port),
          path,
          method: 'GET',
          timeout: timeoutMs,
          headers: { connection: 'close', accept: 'application/json' },
        },
        response => {
          response.resume();
          // Any status means the process scheduled the request. A 5xx is a
          // live worker with a failed check, not a stuck accept queue.
          finish({ state: HEALTHY, statusCode: response.statusCode || 0 });
        }
      );
    } catch {
      finish({ state: DOWN, statusCode: 0 });
      return;
    }

    request.on('timeout', () => {
      request.destroy();
      finish({ state: WEDGED, statusCode: 0 });
    });
    request.on('error', error => {
      const code = error && error.code;
      if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EHOSTUNREACH') {
        finish({ state: DOWN, statusCode: 0 });
        return;
      }
      finish({ state: WEDGED, statusCode: 0 });
    });
    request.end();
  });
}

function noteWorkerProbe(
  record,
  probe,
  now,
  { minAgeMs = 90_000, failuresRequired = 2 } = {}
) {
  if (!probe || probe.state !== WEDGED) {
    return { consecutiveFailures: 0, recycle: false };
  }
  const spawnedAt = Number(record?.spawnedAt) || now;
  // Startup compiles are slow. Strikes begin only after the worker has had
  // time to answer, so a cold start is not recycled for being young.
  if (now - spawnedAt < minAgeMs) {
    return { consecutiveFailures: 0, recycle: false };
  }
  const consecutiveFailures = (Number(record?.consecutiveFailures) || 0) + 1;
  const recycle = consecutiveFailures >= failuresRequired;
  return {
    consecutiveFailures: recycle ? 0 : consecutiveFailures,
    recycle,
  };
}

function decideOwnerRecycle({
  startedAt,
  now,
  wedgeStrikes = 0,
  minAgeMs = 120_000,
  strikesRequired = 3,
  pidAlive = true,
  commandOk = true,
} = {}) {
  if (!pidAlive || !commandOk) return false;
  const started = Date.parse(startedAt || '');
  if (!Number.isFinite(started)) return false;
  if (now - started < minAgeMs) return false;
  return wedgeStrikes >= strikesRequired;
}

function healthPathForSharedService({ label = '', port = 0, env = process.env } = {}) {
  if (Object.prototype.hasOwnProperty.call(env, 'AGLIT_DEV_SERVICE_HEALTH_PATH')) {
    return env.AGLIT_DEV_SERVICE_HEALTH_PATH || '';
  }
  const numericPort = Number(port);
  if (label === 'public-api' || numericPort === 8787 || numericPort === 8789) {
    return '/health';
  }
  return '';
}

function parseCliArgs(argv) {
  const parsed = { host: '127.0.0.1', port: 0, path: '/health', timeoutMs: 2500 };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const next = argv[index + 1];
    if (token === '--host' && next) {
      parsed.host = next;
      index += 1;
    } else if (token === '--port' && next) {
      parsed.port = Number.parseInt(next, 10);
      index += 1;
    } else if (token === '--path' && next) {
      parsed.path = next;
      index += 1;
    } else if (token === '--timeout-ms' && next) {
      parsed.timeoutMs = Number.parseInt(next, 10);
      index += 1;
    }
  }
  return parsed;
}

async function main() {
  const parsed = parseCliArgs(process.argv.slice(2));
  const result = await probeListener(parsed);
  if (result.state === HEALTHY) {
    process.stdout.write(`healthy ${result.statusCode}\n`);
    process.exit(0);
  }
  if (result.state === WEDGED) {
    process.stdout.write('wedged\n');
    process.exit(10);
  }
  process.stdout.write('down\n');
  process.exit(11);
}

module.exports = {
  HEALTHY,
  WEDGED,
  DOWN,
  probeListener,
  noteWorkerProbe,
  decideOwnerRecycle,
  healthPathForSharedService,
};

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(`${error && error.message ? error.message : error}\n`);
    process.exit(11);
  });
}
