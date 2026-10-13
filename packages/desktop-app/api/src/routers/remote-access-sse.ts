import { Response } from 'express';
import { createEncryptedSseEncoder } from './remote-sse-encryption';
import { container } from 'tsyringe';
import { RemoteSessionService } from '../services/remote/remote-session-service';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';

const ENCRYPTED_HEADER = 'X-Aglit-Encrypted';
const MAX_PENDING_SSE_BYTES = 1024 * 1024;
const ENCRYPTED_SSE_WRAPPED = Symbol('aglitEncryptedSseWrapped');

const requiresRemoteEncryption = (req: RemoteAccessRequest): boolean =>
  Boolean(req.remoteUser || [req.originalUrl, req.baseUrl, req.url].some(
    value => typeof value === 'string' && value.startsWith('/remote-access/')
  ));

const requireRemoteKey = (req: RemoteAccessRequest, res: Response): boolean => {
  if (requiresRemoteEncryption(req) && !req.encryptionKey) {
    res.destroy();
    return false;
  }
  return true;
};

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
  if (!requireRemoteKey(req, res)) return;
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
  if (!requireRemoteKey(req, res) || !canWriteRemoteSse(res)) {
    return false;
  }

  try {
    const line = (() => {
      if (!req.encryptionKey || (res as any)[ENCRYPTED_SSE_WRAPPED]) {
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
  if (!requireRemoteKey(req, res) || !canWriteRemoteSse(res)) {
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

export const wrapRemoteSseWrite = (req: RemoteAccessRequest, res: Response): void => {
  if (!requireRemoteKey(req, res) || (res as any)[ENCRYPTED_SSE_WRAPPED]) return;
  if (!req.encryptionKey) return;
  const key = req.encryptionKey;
  const remoteSessionService = container.resolve(RemoteSessionService);
  const encoder = createEncryptedSseEncoder(payload =>
    remoteSessionService.isEncryptedEnvelope(payload)
      ? payload
      : remoteSessionService.encryptPayloadWithKey(key, payload)
  );
  const originalWrite = res.write.bind(res);
  const originalEnd = res.end.bind(res);
  (res as any)[ENCRYPTED_SSE_WRAPPED] = true;

  const writeFrames = (frames: string[]): boolean => {
    let ready = true;
    for (const frame of frames) ready = originalWrite(frame) && ready;
    return ready;
  };
  res.write = ((chunk: any, ...args: any[]) => {
    if (!canWriteRemoteSse(res)) return false;
    try {
      const ready = writeFrames(encoder.push(chunk));
      const callback = args.find(value => typeof value === 'function');
      if (callback) queueMicrotask(callback);
      return ready;
    } catch (error) {
      console.error('❌ [RemoteAccessSSE] Failed to encrypt SSE write:', error);
      res.destroy();
      return false;
    }
  }) as typeof res.write;
  res.end = ((chunk?: any, ...args: any[]) => {
    if (res.destroyed) return res;
    try {
      if (chunk != null && typeof chunk !== 'function') writeFrames(encoder.push(chunk));
      writeFrames(encoder.finish());
      const callback = [chunk, ...args].find(value => typeof value === 'function');
      return callback ? originalEnd(callback) : originalEnd();
    } catch (error) {
      console.error('❌ [RemoteAccessSSE] Failed to finish encrypted SSE:', error);
      res.destroy();
      return res;
    }
  }) as typeof res.end;
};
