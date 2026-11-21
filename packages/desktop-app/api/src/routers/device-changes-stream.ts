import type { Request, Response } from 'express';
import { subscribeSessionTodoChanges } from '@aglit-ai/runtime-api/node/conversations/session-todo-store';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import {
  parseDeviceChangeTopics,
  registerDeviceChangeSource,
  subscribeDeviceChanges,
  type DeviceChangeTopic,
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
 * normal authorized endpoint. The first frame asks the client to reconcile every
 * requested topic so a reconnect never depends on a missed notice.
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
  const pending = new Set<DeviceChangeTopic>();
  let release: (() => void) | undefined;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearTimeout(flush);
    clearInterval(keepAlive);
    pending.clear();
    release?.();
  };
  const end = () => {
    cleanup();
    if (!res.writableEnded) res.end();
  };
  req.once('aborted', cleanup);
  res.once('close', cleanup);
  const write = (changed: DeviceChangeTopic[], reconcile = false) => {
    if (closed) return;
    if (!writeRemoteSseData(remoteReq, res, { type: 'changed', topics: changed, reconcile }))
      end();
  };
  release = subscribeDeviceChanges(topics, topic => {
    if (closed) return;
    pending.add(topic);
    flush ??= setTimeout(() => {
      flush = undefined;
      const changed = [...pending];
      pending.clear();
      if (changed.length) write(changed);
    }, 100);
  });
  write(topics, true);
  if (closed) return;
  // Proxy keep-alive only; no device state is read on this timer.
  keepAlive = setInterval(() => {
    if (!writeRemoteSseComment(remoteReq, res)) end();
  }, 30_000);
}
