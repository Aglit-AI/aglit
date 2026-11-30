import type { Response } from 'express';
import { container } from 'tsyringe';
import type { RemoteAccessRequest } from '../../middleware/remote-api-access-security-middleware';
import { getAuthenticatedRemoteChannel } from '../../middleware/remote-channel-principal';
import { applyRemoteSseHeaders, writeRemoteSseComment, writeRemoteSseData } from '../../routers/remote-access-sse';
import type { FileStorageManager } from '../core/file-storage-manager';
import { isRemoteClientLeaseRevoked } from '../remote/remote-client-revocation-lease';
import { RemoteSessionService } from '../remote/remote-session-service';
import { getTaskDefinitionEmployeeId } from '../task/task-definition-contract';
import { TaskService } from '../task/task-service';
import { authorizeTaskAction } from '../tool/first-party-providers/system/tools/task-action-authorization';
import { enrolledEmployeeTaskSourceDeviceId, isEnrolledEmployeeTaskSource } from './employee-tool-execution-support';

/** Validates a versioned private task-run watch request; responds and returns false when it is not admitted. */
export async function admitEmployeeTaskRunWatch(req: RemoteAccessRequest, res: Response, storage: FileStorageManager,
  watch: { version: unknown; stableId: unknown; args: Record<string, any>; acceptsStream: boolean; scoped: boolean }): Promise<boolean> {
  const { args } = watch;
  if (watch.version !== 1 || watch.stableId !== 'p1_task' || args.action !== 'get_run' ||
      typeof args.taskId !== 'string' || !args.taskId.trim() || typeof args.runId !== 'string' || !args.runId.trim() ||
      watch.scoped || args.employee_id !== undefined || !watch.acceptsStream) {
    res.status(400).json({ error: 'Invalid private employee task-run watch' });
    return false;
  }
  if (!(await isEnrolledEmployeeTaskSource(req, storage).catch(() => false))) {
    res.status(403).json({ error: 'Enrolled employee computer required' });
    return false;
  }
  return true;
}

export async function streamEmployeeTaskRunStatus(req: RemoteAccessRequest, res: Response, storage: FileStorageManager,
  employeeId: string, taskId: string, runId: string): Promise<void> {
  const sessionId = req.remoteSession?.sessionId;
  const userEmail = req.remoteUser?.email;
  const sessionToken = req.get('x-aglit-remote-session');
  const channel = getAuthenticatedRemoteChannel(req);
  if (!sessionId || !userEmail || !sessionToken || !req.encryptionKey || channel?.kind !== 'viewer' || !channel.stream) {
    res.status(403).json({ error: 'Authenticated private employee stream required' });
    return;
  }

  const controller = new AbortController();
  const close = () => controller.abort();
  const sessions = container.resolve(RemoteSessionService);
  const tasks = container.resolve(TaskService);
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const revoked = () => isRemoteClientLeaseRevoked(storage.userDataPath, sessionId);
  const releaseRevocation = sessions.onClientRevoked(() => {
    if (revoked()) { close(); res.destroy(); }
  });
  res.once('close', close);
  if (res.destroyed) close();
  const currentPeer = async () => {
    if (controller.signal.aborted || revoked()) return false;
    const [{ session }, source] = await Promise.all([
      sessions.validateSessionToken({ sessionToken, userEmail, userAgent: req.get('user-agent'), ipAddress: req.ip }),
      enrolledEmployeeTaskSourceDeviceId(req, storage),
    ]);
    return session?.sessionId === sessionId && source !== null && !revoked();
  };
  const accessibleTask = async () => {
    const executionTask = await tasks.getTaskForExecution(taskId);
    const admission = authorizeTaskAction({ action: 'get_run', task: executionTask, taskId,
      callerEmployeeId: employeeId, employeeIdProvided: false });
    if (!admission.allowed) return null;
    const task = await tasks.getTaskForLifecycle(taskId);
    return task && getTaskDefinitionEmployeeId(task) === employeeId ? task : null;
  };

  try {
    const task = await accessibleTask();
    if (!task) {
      if (!controller.signal.aborted) res.status(404).json({ error: 'Employee task is unavailable' });
      return;
    }
    await tasks.followTaskRunStatus(task.id, runId, controller.signal, async status => {
      const [authorized, latest] = await Promise.all([currentPeer(), accessibleTask()]);
      if (controller.signal.aborted) return;
      if (!authorized || revoked() || latest?.id !== task.id) {
        if (res.headersSent) res.destroy();
        else res.status(403).json({ error: 'Employee task-run authorization changed' });
        close();
        return;
      }
      if (!res.headersSent) {
        res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
        applyRemoteSseHeaders(req, res);
        res.flushHeaders();
        heartbeat = setInterval(() => {
          if (revoked() || !writeRemoteSseComment(req, res)) res.destroy();
        }, 20_000);
        heartbeat.unref();
      }
      if (!writeRemoteSseData(req, res, { version: 1, status })) {
        res.destroy();
        close();
      } else if (status === null || status === 'succeeded' || status === 'failed' || status === 'cancelled') {
        res.end();
        close();
      }
    });
  } catch {
    if (res.headersSent) res.destroy();
    else if (!controller.signal.aborted) res.status(503).json({ error: 'Employee task-run change feed is unavailable' });
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    releaseRevocation();
    res.off('close', close);
    close();
  }
}
