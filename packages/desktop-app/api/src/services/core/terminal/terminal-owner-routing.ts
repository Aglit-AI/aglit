import type { Request, Response } from 'express';
import { request } from 'http';
import type { FileStorageManager } from '../file-storage-manager';

type TerminalMetadata = {
  employeeId?: string;
  sessionId?: string;
  isActive?: boolean;
  ownerProcessPid?: number;
};

type Generation = {
  pid?: number;
  status?: string;
  mainPort?: number;
  remotePort?: number;
};

const isPort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 65535;

/**
 * Called only after the consolidated HTTP security boundary and generated input
 * validation. Terminal IDs select resources; the canonical supervisor record
 * supplies the serving port. Preserve credentials so the owner repeats the same boundary.
 */
export async function forwardTerminalRequestToOwner(
  req: Request,
  res: Response,
  storage: FileStorageManager,
  scope: { employeeId: string; sessionId?: string; toolId: string; args: Record<string, unknown> }
): Promise<boolean> {
  const { employeeId, sessionId, toolId, args } = scope;
  const windowId = args.windowId;
  if (
    toolId !== 'p1_terminal' ||
    args.action === 'open' ||
    typeof windowId !== 'string' ||
    !sessionId ||
    !req.socket?.localPort ||
    typeof req.originalUrl !== 'string'
  )
    return false;

  // Storage namespaces are internal routing context, never arbitrary paths.
  if (![employeeId, sessionId, windowId].every(value => /^[a-zA-Z0-9_-]+$/.test(value))) {
    throw new Error('Invalid terminal owner scope');
  }
  const metadata = await storage.get<TerminalMetadata>(
    `sessions/${sessionId}/terminals/${windowId}/terminal`,
    'metadata'
  );
  if (!metadata) return false;
  if (metadata.employeeId !== employeeId || metadata.sessionId !== sessionId) {
    throw new Error('Terminal owner scope does not match the requested agent and session');
  }
  if (!metadata.isActive || !metadata.ownerProcessPid || metadata.ownerProcessPid === process.pid) {
    return false;
  }

  let owner: Generation | undefined;
  try {
    // Direct deploy.json reads can remain stale after the SQLite storage migration.
    const state = await storage.get<{ generations?: Record<string, Generation> }>(
      'deploy',
      'runtime-generations'
    );
    const generations = Object.values(state?.generations ?? {}) as Generation[];
    owner = generations.find(generation => generation?.pid === metadata.ownerProcessPid);
    if (
      !owner ||
      !['ready', 'draining'].includes(owner.status ?? '') ||
      !isPort(owner.mainPort) ||
      !isPort(owner.remotePort)
    ) {
      throw new Error('Terminal owner is not a serving runtime generation');
    }
    process.kill(metadata.ownerProcessPid, 0);
  } catch {
    throw new Error('Terminal owning runtime is unavailable; no terminal action was performed');
  }
  const port =
    req.socket.localPort === Number(process.env.SERVER_PORT) ? owner.mainPort! : owner.remotePort!;
  if (port === req.socket.localPort) {
    throw new Error('Terminal owning runtime identity does not match this listener');
  }

  const body = JSON.stringify(req.body);
  const headers = { ...req.headers };
  delete headers.host;
  delete headers.connection;
  delete headers['transfer-encoding'];
  headers['content-length'] = String(Buffer.byteLength(body));
  await new Promise<void>((resolve, reject) => {
    const fail = (error: Error) => {
      if (res.headersSent || res.destroyed) {
        res.destroy(error);
        resolve();
      } else {
        reject(error);
      }
    };
    const upstream = request(
      {
        hostname: '127.0.0.1',
        port,
        path: req.originalUrl,
        method: 'POST',
        headers,
      },
      response => {
        clearTimeout(headerTimer);
        res.statusCode = response.statusCode ?? 502;
        for (const [name, value] of Object.entries(response.headers)) {
          if (value !== undefined && !['connection', 'transfer-encoding'].includes(name)) {
            res.setHeader(name, value);
          }
        }
        response.on('error', fail);
        response.on('end', resolve);
        response.pipe(res);
      }
    );
    // Bound transport startup only. Once the owner responds, a pending approval
    // or streaming operation retains its existing tool-level lifetime policy.
    const headerTimer = setTimeout(() => {
      upstream.destroy(
        new Error('Terminal owner did not return response headers within 30 seconds')
      );
    }, 30_000);
    headerTimer.unref();
    // The owner acknowledges an authenticated terminal request with HTTP 100
    // before waiting for approval. That proves transport startup without
    // shortening the existing approval/tool lifetime or changing final headers.
    upstream.on('information', response => {
      if (response.statusCode === 100) clearTimeout(headerTimer);
    });
    const abort = () => {
      if (!res.writableEnded) upstream.destroy(new Error('Terminal owner client disconnected'));
    };
    res.once('close', abort);
    upstream.once('close', () => {
      clearTimeout(headerTimer);
      res.off('close', abort);
    });
    upstream.on('error', error => {
      // Never retry a mutation after dispatch: the owner may already have acted.
      fail(new Error(`Terminal owner request failed; outcome is unverified: ${error.message}`));
    });
    upstream.end(body);
  });
  return true;
}
