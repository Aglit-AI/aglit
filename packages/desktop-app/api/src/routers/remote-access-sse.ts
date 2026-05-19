import { Response } from 'express';
import { container } from 'tsyringe';
import { RemoteSessionService } from '../services/remote/remote-session-service';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';

const ENCRYPTED_HEADER = 'X-Aglit-Encrypted';

const ensureExposedHeaders = (res: Response, headers: string[]): void => {
  const existing = res.getHeader('Access-Control-Expose-Headers');
  const current =
    typeof existing === 'string'
      ? existing
          .split(',')
          .map(entry => entry.trim())
          .filter(Boolean)
      : [];
  const normalized = new Set(current.map(value => value.toLowerCase()));
  let updated = false;
  for (const header of headers) {
    const trimmed = header.trim();
    if (!trimmed) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (!normalized.has(key)) {
      normalized.add(key);
      current.push(trimmed);
      updated = true;
    }
  }
  if (updated) {
    res.setHeader('Access-Control-Expose-Headers', current.join(', '));
  }
};

const flushRemoteSse = (res: Response): void => {
  const flush = (res as Response & { flush?: () => void }).flush;
  if (typeof flush === 'function') {
    flush.call(res);
  }
};

export const applyRemoteSseHeaders = (req: RemoteAccessRequest, res: Response): void => {
  if (!req.encryptionKey) {
    return;
  }
  if (res.headersSent) {
    return;
  }
  res.setHeader(ENCRYPTED_HEADER, '1');
  ensureExposedHeaders(res, [ENCRYPTED_HEADER]);
};

export const writeRemoteSseData = (
  req: RemoteAccessRequest,
  res: Response,
  payload: unknown
): boolean => {
  if (res.writableEnded || res.destroyed) {
    return false;
  }

  try {
    const line = (() => {
      if (!req.encryptionKey) {
        return `data: ${JSON.stringify(payload)}\n\n`;
      }
      const remoteSessionService = container.resolve(RemoteSessionService);
      const encrypted = remoteSessionService.encryptPayloadWithKey(req.encryptionKey, payload);
      return `data: ${JSON.stringify(encrypted)}\n\n`;
    })();

    const ok = res.write(line);
    flushRemoteSse(res);
    if (!ok && req.socket) {
      req.socket.once('drain', () => undefined);
    }
    return true;
  } catch (error) {
    console.error('❌ [RemoteAccessSSE] Failed to write SSE payload:', error);
    return false;
  }
};

export const writeRemoteSseComment = (
  req: RemoteAccessRequest,
  res: Response,
  comment = 'keep-alive'
): boolean => {
  if (res.writableEnded || res.destroyed) {
    return false;
  }

  try {
    const ok = res.write(`: ${comment}\n\n`);
    flushRemoteSse(res);
    if (!ok && req.socket) {
      req.socket.once('drain', () => undefined);
    }
    return true;
  } catch (error) {
    console.error('❌ [RemoteAccessSSE] Failed to write SSE comment:', error);
    return false;
  }
};

export const writeRemoteSsePadding = (
  req: RemoteAccessRequest,
  res: Response,
  minimumBytes = 4096
): boolean => {
  const padding = ' '.repeat(Math.max(0, minimumBytes));
  return writeRemoteSseComment(req, res, `open${padding}`);
};

const extractSsePayload = (chunk: string): unknown => {
  const lines = chunk
    .split('\n')
    .map(line => line.trimEnd())
    .filter(line => line.startsWith('data:'));
  const payloadText = lines.map(line => line.slice(5).trimStart()).join('\n');
  if (!payloadText) {
    return null;
  }
  try {
    return JSON.parse(payloadText);
  } catch {
    return payloadText;
  }
};

export const wrapRemoteSseWrite = (req: RemoteAccessRequest, res: Response): void => {
  if (!req.encryptionKey) {
    return;
  }

  const remoteSessionService = container.resolve(RemoteSessionService);
  const originalWrite = res.write.bind(res);

  res.write = ((chunk: any, ...args: any[]) => {
    try {
      const text =
        typeof chunk === 'string' ? chunk : Buffer.isBuffer(chunk) ? chunk.toString('utf8') : null;
      if (!text || !text.includes('data:')) {
        return originalWrite(chunk, ...args);
      }

      const payload = extractSsePayload(text);
      if (payload === null) {
        return originalWrite(chunk, ...args);
      }

      const encrypted = remoteSessionService.encryptPayloadWithKey(req.encryptionKey!, payload);
      return originalWrite(`data: ${JSON.stringify(encrypted)}\n\n`, ...args);
    } catch (error) {
      console.error('❌ [RemoteAccessSSE] Failed to wrap SSE write:', error);
      return originalWrite(chunk, ...args);
    }
  }) as typeof res.write;
};
