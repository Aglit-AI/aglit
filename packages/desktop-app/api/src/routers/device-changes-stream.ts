import type { Request, Response } from 'express';
import { subscribeSessionTodoChanges } from '@aglit-ai/runtime-api/node/conversations/session-todo-store';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import {
  deviceChangeCheckpoint,
  parseDeviceChangeTopics,
  registerDeviceChangeSource,
  subscribeDeviceChanges,
} from '../services/core/device-change-bus';
import { writeRemoteSseComment, writeRemoteSseData } from './remote-access-sse';

let storageSourcesRegistered = false;
function registerStorageSources(storage: FileStorageManager): void {
  if (storageSourcesRegistered) return;
  storageSourcesRegistered = true;
  registerDeviceChangeSource('remote-devices', async emit => {
    const releaseSessions = await storage.subscribeNamespace('security/remoteAccess', emit);
    try {
      const releaseRevocations = await storage.subscribeNamespace('security/client-revocation-outbox', emit);
      return () => { releaseSessions(); releaseRevocations(); };
    } catch (error) {
      releaseSessions();
      throw error;
    }
  });
  registerDeviceChangeSource('stream-devices', async emit => {
    const releases: Array<() => void> = [];
    try {
      for (const namespace of ['employee-phone-attachments', 'employee-device-descriptions', 'customer-local-guest-configuration-v1', 'agents'])
        releases.push(await storage.subscribeNamespace(namespace, emit));
    } catch (error) {
      releases.forEach(release => release());
      throw error;
    }
    return () => releases.forEach(release => release());
  });
  registerDeviceChangeSource('tasks', async emit => {
    const releases = [subscribeSessionTodoChanges(emit)];
    try {
      for (const namespace of ['tasks', 'managed-task-runtime'])
        releases.push(await storage.subscribeNamespace(namespace, emit));
    } catch (error) {
      releases.forEach(release => release());
      throw error;
    }
    return () => releases.forEach(release => release());
  });
}

/** Metadata-free change notices on the existing authenticated/encrypted SSE boundary.
 * A notice carries only coarse topic names; clients re-read each surface through its
 * normal authorized endpoint. A reconnect reconciles changed topics or every
 * admitted topic when its checkpoint has expired.
 */
export function streamDeviceChanges(req: Request, res: Response, storage: FileStorageManager): void {
  registerStorageSources(storage);
  const remoteReq = req as RemoteAccessRequest;
  const topics = parseDeviceChangeTopics(req.query.topics).filter(topic =>
    topic !== 'remote-devices' || (!remoteReq.remoteUser && !remoteReq.remoteSession && !remoteReq.encryptionKey)
  );
  let closed = false;
  let flush: ReturnType<typeof setTimeout> | undefined;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  let release: (() => void) | undefined;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearTimeout(flush);
    clearInterval(keepAlive);
    release?.();
  };
  const end = () => {
    cleanup();
    if (!res.writableEnded) res.end();
  };
  req.once('aborted', cleanup);
  res.once('close', cleanup);
  let after = typeof req.query.after === 'string' ? req.query.after : undefined;
  const write = (reconcile = false) => {
    if (closed) return;
    const { cursor, changed } = deviceChangeCheckpoint(topics, after);
    after = cursor;
    if (!writeRemoteSseData(remoteReq, res, { type: 'changed', topics: changed, reconcile, cursor, ...(reconcile ? { supportedTopics: topics } : {}) }))
      end();
  };
  release = subscribeDeviceChanges(topics, () => {
    if (closed) return;
    flush ??= setTimeout(() => {
      flush = undefined;
      write();
    }, 100);
  });
  write(true);
  if (closed) return;
  // Proxy keep-alive only; no device state is read on this timer.
  keepAlive = setInterval(() => {
    if (!writeRemoteSseComment(remoteReq, res)) end();
  }, 30_000);
}
