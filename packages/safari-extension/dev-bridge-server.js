#!/usr/bin/env node

const http = require('node:http');

const port = Number(process.env.SERVER_PORT || process.env.PORT || 49117);

const state = {
  pending: [],
  claimed: new Map(),
  completions: new Map(),
  waiters: new Map(),
  lastDrainAt: null,
  lastCompleteAt: null,
};

function writeJson(response, statusCode, payload) {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', chunk => {
      raw += chunk;
    });
    request.on('end', () => {
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    request.on('error', reject);
  });
}

function getStatus() {
  return {
    ok: true,
    status: {
      pendingCount: state.pending.length,
      queuedIds: state.pending.map(command => command.id),
      claimedCount: state.claimed.size,
      lastDrainAt: state.lastDrainAt,
      lastCompleteAt: state.lastCompleteAt,
    },
  };
}

function settleWaiter(id, payload) {
  const waiter = state.waiters.get(id);
  if (!waiter) {
    return;
  }
  clearTimeout(waiter.timeout);
  state.waiters.delete(id);
  waiter.resolve(payload);
}

const server = http.createServer(async (request, response) => {
  try {
    if (request.method === 'GET' && request.url === '/system/health') {
      writeJson(response, 200, {
        success: true,
        message: 'Safari dev bridge is healthy',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    if (request.method === 'GET' && request.url === '/system/safari-extension/bridge/status') {
      writeJson(response, 200, getStatus());
      return;
    }

    if (request.method === 'POST' && request.url === '/system/safari-extension/bridge/enqueue') {
      const body = await readBody(request);
      const id = `bridge_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
      const timeoutMs = Number(body.timeoutMs || 20_000);
      const command = {
        id,
        type: String(body.type || 'unknown'),
        payload: body.payload && typeof body.payload === 'object' ? body.payload : {},
        enqueuedAt: new Date().toISOString(),
      };

      state.pending.push(command);

      const completion = await new Promise(resolve => {
        const timeout = setTimeout(() => {
          state.waiters.delete(id);
          resolve({
            ok: false,
            commandId: id,
            error: `Timed out waiting for completion after ${timeoutMs}ms`,
          });
        }, timeoutMs);

        state.waiters.set(id, { resolve, timeout });
      });

      writeJson(response, 200, completion);
      return;
    }

    if (request.method === 'POST' && request.url === '/system/safari-extension/bridge/drain') {
      const body = await readBody(request);
      const limit = Math.max(1, Number(body.limit || 1));
      const commands = state.pending.splice(0, limit);
      const claimedAt = new Date().toISOString();

      for (const command of commands) {
        state.claimed.set(command.id, {
          ...command,
          claimedAt,
        });
      }

      state.lastDrainAt = claimedAt;
      writeJson(response, 200, {
        ok: true,
        commands,
        claimedAt,
      });
      return;
    }

    if (request.method === 'POST' && request.url === '/system/safari-extension/bridge/complete') {
      const body = await readBody(request);
      const id = String(body.id || '');
      if (!id) {
        writeJson(response, 400, { ok: false, error: 'Missing command id' });
        return;
      }

      const claimed = state.claimed.get(id) || null;
      state.claimed.delete(id);
      const completedAt = new Date().toISOString();
      const payload = {
        ok: Boolean(body.ok),
        commandId: id,
        result: Object.prototype.hasOwnProperty.call(body, 'result') ? body.result : null,
        error: typeof body.error === 'string' ? body.error : null,
        completedAt,
      };
      state.completions.set(id, payload);
      state.lastCompleteAt = completedAt;
      settleWaiter(id, payload);

      writeJson(response, 200, {
        ok: true,
        command: claimed,
        completion: payload,
      });
      return;
    }

    writeJson(response, 404, { ok: false, error: 'Not found' });
  } catch (error) {
    writeJson(response, 500, {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[safari-dev-bridge] listening on http://127.0.0.1:${port}`);
});
