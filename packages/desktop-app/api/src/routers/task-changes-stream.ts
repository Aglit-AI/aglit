import type { Request, Response } from 'express';
import { subscribeSessionTodoChanges } from '@aglit-ai/runtime-api/node/conversations/session-todo-store';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { writeRemoteSseData, writeRemoteSseComment } from './remote-access-sse';

/** Metadata-free invalidations on the existing authenticated/encrypted SSE boundary.
 * Every client reconciles through the normal authorized, cursor-paged task list.
 */
export async function streamTaskChanges(
  req: Request,
  res: Response,
  storage: FileStorageManager
): Promise<void> {
  const remoteReq = req as RemoteAccessRequest;
  let closed = false;
  let pending: ReturnType<typeof setTimeout> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const releases: Array<() => void> = [];
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearTimeout(pending);
    clearInterval(heartbeat);
    releases.splice(0).forEach(release => release());
  };
  req.once('aborted', cleanup);
  res.once('close', cleanup);
  const publish = () => {
    pending = undefined;
    if (closed) return;
    if (!writeRemoteSseData(remoteReq, res, { type: 'tasks_changed' })) {
      cleanup();
      res.end();
    }
  };
  const changed = () => {
    if (!closed && !pending) pending = setTimeout(publish, 100);
  };
  try {
    releases.push(subscribeSessionTodoChanges(changed));
    for (const namespace of ['tasks', 'managed-task-runtime']) {
      const release = await storage.subscribeNamespace(namespace, changed);
      if (closed) {
        release();
        return;
      }
      releases.push(release);
    }
    // Subscribe first, then reconcile. Reconnects recover missed changes through
    // a fresh authorized snapshot; revision numbers and task IDs stay server-side.
    publish();
    if (closed) return;
    heartbeat = setInterval(() => {
      if (!writeRemoteSseComment(remoteReq, res)) {
        cleanup();
        res.end();
      }
    }, 30_000);
  } catch (error) {
    cleanup();
    res.end();
    console.warn('[TaskChangesStream] Subscription failed:', error);
  }
}
