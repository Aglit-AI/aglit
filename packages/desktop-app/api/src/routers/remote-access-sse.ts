import { Response } from 'express';
import { container } from 'tsyringe';
import { RemoteSessionService } from '../services/remote/remote-session-service';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';

const ENCRYPTED_HEADER = 'X-Aglit-Encrypted';
const MAX_PENDING_SSE_BYTES = 1024 * 1024;

// A stalled client must not retain an unlimited copy of every device event. Already accepted
// writes may drain normally; once the backlog exceeds the bound, disconnect this client so its
// normal reconnect/snapshot path can catch up. Never silently drop an event on a live connection.
const canWriteRemoteSse = (res: Response): boolean => {
  if (res.writableEnded || res.destroyed) return false;
  if (res.writableLength > MAX_PENDING_SSE_BYTES) {
    res.destroy();
    return false;
  }
  return true;
};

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
  if (!canWriteRemoteSse(res)) {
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

    res.write(line);
    flushRemoteSse(res);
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
  if (!canWriteRemoteSse(res)) {
    return false;
  }

  try {
    res.write(`: ${comment}\n\n`);
    flushRemoteSse(res);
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
  const remoteSessionService = req.encryptionKey ? container.resolve(RemoteSessionService) : null;
  const originalWrite = res.write.bind(res);

  res.write = ((chunk: any, ...args: any[]) => {
    if (!canWriteRemoteSse(res)) return false;
    if (!remoteSessionService) return originalWrite(chunk, ...args);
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
      // An encrypted stream must never fall back to sending the plaintext event.
      res.destroy();
      return false;
    }
  }) as typeof res.write;
};
