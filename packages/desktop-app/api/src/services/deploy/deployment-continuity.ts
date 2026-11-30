import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import fs from 'fs';
import path from 'path';
import { container } from 'tsyringe';

import { PathManager } from '../../utils/path-manager';
import {
  getActiveProviderInvocations,
  getActiveToolCount,
  getResidentProviderInvocations,
} from '../chat/chat-orchestrator-service';
import { RemoteDesktopWebRtcService } from '../core/desktop/remote-desktop-webrtc-service';
import { TaskService } from '../task/task-service';

export type LinkedTaskRunContinuitySnapshot = {
  taskId: string;
  taskStatus: string;
  runId: string | null;
  runStatus: string;
  chatSessionId: string | null;
};

export type ProviderTaskLinkage = {
  employeeId: string | null;
  sessionId: string | null;
  status: 'linked' | 'unlinked' | 'unknown';
  reason?:
    | 'provider_scope_missing'
    | 'session_config_unavailable'
    | 'task_missing'
    | 'task_run_missing'
    | 'task_lookup_unavailable';
  taskRun?: LinkedTaskRunContinuitySnapshot;
};

export type RuntimeDrainStatus = {
  success: true;
  generationId: string | null;
  activeProviderInvocations: number;
  activeProviderSessionIds: string[];
  activeWebRtcSessions: number;
  activeWebRtcSessionIds: string[];
  activeTaskRuns: LinkedTaskRunContinuitySnapshot[];
  providerTaskLinkages: ProviderTaskLinkage[];
  unknownProviderLinkages: number;
  timestamp: string;
};

export const readProviderTaskLinkage = async (input: {
  employeeId?: string;
  sessionId?: string;
}): Promise<ProviderTaskLinkage> => {
  const employeeId = input.employeeId?.trim() || null;
  const sessionId = input.sessionId?.trim() || null;
  if (!employeeId || !sessionId) {
    return { employeeId, sessionId, status: 'unknown', reason: 'provider_scope_missing' };
  }
  const configPath = employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', sessionId, 'session-config.json');
  let config: Record<string, unknown>;
  try {
    config = JSON.parse(await fs.promises.readFile(configPath, 'utf8')) as Record<string, unknown>;
  } catch {
    return { employeeId, sessionId, status: 'unknown', reason: 'session_config_unavailable' };
  }
  const taskId =
    typeof config.taskId === 'string' && config.taskId.trim()
      ? config.taskId.trim()
      : typeof config.ticketId === 'string' && config.ticketId.trim()
        ? config.ticketId.trim()
        : '';
  if (!taskId) return { employeeId, sessionId, status: 'unlinked' };
  const configuredRunId =
    typeof config.taskRunId === 'string' && config.taskRunId.trim()
      ? config.taskRunId.trim()
      : null;
  try {
    const taskService = container.resolve(TaskService);
    const [task, runs] = await Promise.all([
      taskService.getTask(taskId),
      taskService.listTaskRuns(taskId),
    ]);
    if (!task) return { employeeId, sessionId, status: 'unknown', reason: 'task_missing' };
    const run = runs.find(candidate =>
      configuredRunId ? candidate.id === configuredRunId : candidate.chatSessionId === sessionId
    );
    if (!run) return { employeeId, sessionId, status: 'unknown', reason: 'task_run_missing' };
    const runRecord = run as Record<string, unknown>;
    return {
      employeeId,
      sessionId,
      status: 'linked',
      taskRun: {
        taskId: task.id,
        taskStatus: String(task.status ?? 'unknown'),
        runId: run.id,
        runStatus: String(
          runRecord.executionStatus ?? runRecord.state ?? runRecord.status ?? 'unknown'
        ),
        chatSessionId:
          typeof run.chatSessionId === 'string' && run.chatSessionId.trim()
            ? run.chatSessionId.trim()
            : null,
      },
    };
  } catch {
    return { employeeId, sessionId, status: 'unknown', reason: 'task_lookup_unavailable' };
  }
};

export const getRuntimeDrainStatus = async (includeProviderTaskLinkages = true): Promise<RuntimeDrainStatus> => {
  // Active-session snapshots also retain stopped/ended history for presentation.
  // Keep logical work, approvals and in-flight tools, then union physical owners:
  // a released/finalized provider still blocks retirement until its PID exits.
  const providersByStreamId = new Map<
    string,
    { employeeId?: string; sessionId?: string }
  >();
  for (const invocation of getActiveProviderInvocations(true, 'runtime')) {
    if (
      (invocation.status !== 'ended' && invocation.status !== 'stopped') ||
      invocation.hasPendingApproval === true ||
      getActiveToolCount(invocation.sessionId ?? '') > 0
    ) providersByStreamId.set(invocation.streamId, invocation);
  }
  for (const invocation of getResidentProviderInvocations('runtime')) {
    const current = providersByStreamId.get(invocation.streamId);
    providersByStreamId.set(invocation.streamId, {
      employeeId: current?.employeeId ?? invocation.employeeId,
      sessionId: current?.sessionId ?? invocation.sessionId,
    });
  }
  const providers = Array.from(providersByStreamId.values());
  // Discovery can retain failed connection attempts while a viewer retries.
  // An unanswered offer has no established viewer to preserve during activation.
  // Keep unknown states blocking, alongside every answered connection.
  const webRtcSessions = container.resolve(RemoteDesktopWebRtcService).listActiveSessions()
    .filter(session => session.hasAnswer !== false);
  const providerTaskLinkages = includeProviderTaskLinkages ? await Promise.all(providers.map(readProviderTaskLinkage)) : [];
  const activeTaskRuns = providerTaskLinkages.flatMap(linkage =>
    linkage.status === 'linked' && linkage.taskRun ? [linkage.taskRun] : []
  );
  return {
    success: true,
    generationId: process.env.AGLIT_DEPLOY_GENERATION_ID?.trim() || null,
    activeProviderInvocations: providers.length,
    activeProviderSessionIds: [
      ...new Set(providers.map(provider => provider.sessionId?.trim()).filter(Boolean)),
    ].sort() as string[],
    activeWebRtcSessions: webRtcSessions.length,
    activeWebRtcSessionIds: [
      ...new Set(webRtcSessions.map(session => session.sessionId?.trim()).filter(Boolean)),
    ].sort() as string[],
    activeTaskRuns,
    providerTaskLinkages,
    unknownProviderLinkages: providerTaskLinkages.filter(linkage => linkage.status === 'unknown')
      .length,
    timestamp: new Date().toISOString(),
  };
};

const FAILED_CONTINUITY_STATUSES = new Set([
  'cancelled',
  'canceled',
  'failed',
  'interrupted',
  'terminated',
]);

export const hasLinkedTaskRunContinuity = (
  before: LinkedTaskRunContinuitySnapshot | null,
  after: LinkedTaskRunContinuitySnapshot | null,
  sessionId: string
): boolean => {
  if (!before) return after === null;
  if (!after) return false;
  if (before.taskId !== after.taskId || before.runId !== after.runId) return false;
  if (after.chatSessionId !== sessionId) return false;
  return (
    !FAILED_CONTINUITY_STATUSES.has(after.taskStatus.toLowerCase()) &&
    !FAILED_CONTINUITY_STATUSES.has(after.runStatus.toLowerCase())
  );
};
