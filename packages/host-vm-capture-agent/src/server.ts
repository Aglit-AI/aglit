import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

import { isAuthorized } from './auth.js';
import type { HostVmCaptureAdapter, HostVmCaptureConfig } from './types.js';
import { readJsonBody, sendError, sendJson } from './http-utils.js';
import { parseInputEvent } from './input-validation.js';

export type HostVmCaptureServer = {
  close(): Promise<void>;
};

const routePath = (req: IncomingMessage): string => {
  const host = req.headers.host || '127.0.0.1';
  return new URL(req.url || '/', `http://${host}`).pathname;
};

export const startHostVmCaptureServer = (
  config: HostVmCaptureConfig,
  adapter: HostVmCaptureAdapter
): Promise<HostVmCaptureServer> =>
  new Promise(resolve => {
    const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const path = routePath(req);
      try {
        if (req.method === 'GET' && path === '/health') {
          sendJson(res, 200, await adapter.health());
          return;
        }

        if (!isAuthorized(req, config.token)) {
          sendError(res, 401, 'Unauthorized');
          return;
        }

        if (req.method === 'GET' && path === '/frame') {
          const frame = await adapter.captureFrame();
          res.writeHead(200, {
            'content-type': frame.contentType,
            'content-length': frame.png.length,
            'cache-control': 'no-store',
            'x-aglit-host-vm-adapter': frame.adapter,
            'x-aglit-host-vm-captured-at': frame.capturedAt,
            'x-aglit-host-vm-frame-width': String(frame.width),
            'x-aglit-host-vm-frame-height': String(frame.height),
          });
          res.end(frame.png);
          return;
        }

        if (req.method === 'POST' && path === '/input') {
          const body = await readJsonBody(req);
          const input = parseInputEvent(body);
          sendJson(res, 200, await adapter.dispatchInput(input));
          return;
        }

        sendError(res, 404, 'Not found');
      } catch (error) {
        sendError(res, 500, error instanceof Error ? error.message : String(error));
      }
    });

    server.listen(config.port, config.bindHost, () => {
      resolve({
        close: () =>
          new Promise<void>((closeResolve, closeReject) => {
            server.close(error => {
              if (error) {
                closeReject(error);
                return;
              }
              closeResolve();
            });
          }),
      });
    });
  });
