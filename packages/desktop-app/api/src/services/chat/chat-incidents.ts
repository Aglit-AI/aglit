import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { container } from 'tsyringe';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { parseSessionConfigPayload } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { EmployeeManagementService } from '../agent/employee-management-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import { readReassignmentProject } from '../devices/task-reassignment-project';
import { projectPreferencePrincipal } from '../provider/project-preference-resolution';
import { currentModelOwner } from '../provider/user-model-connections';
import type { ToolExecutionContext } from '../tool/tool-provider-types';

type Severity = 'high' | 'low';
export type IncidentCount = { employeeId: string; model: string; effort: string; severity: Severity; count: number };
type Incident = {
  id: string; employeeId: string; sessionId: string; taskId: string | null;
  model: string; severity: Severity; summary: string; recordedAt: number;
};

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;

export async function recordChatIncident(storage: FileStorageManager, args: Record<string, unknown>, context?: ToolExecutionContext) {
  const { severity } = args;
  const summary = text(args.summary);
  if ((severity !== 'high' && severity !== 'low') || !summary || summary.length > 1000 || summary.includes('\0')) {
    throw Error('Provide a high or low severity and a summary of 1–1000 characters.');
  }
  if (!context?.id || !context.employeeId || !context.sessionId || context.persistExecution === false) {
    throw Error('Record an incident from its originating chat or task.');
  }
  const { id, employeeId, sessionId } = context;
  const owner = await currentModelOwner(storage);
  if (projectPreferencePrincipal(owner, context).ownerId !== owner.ownerId) throw Error('Only the computer owner can record an incident.');
  const sessionPath = resolveSessionPath(storage, { employeeId, sessionId });
  const [{ value: config }, project, agent] = await Promise.all([
    readFile(path.join(sessionPath, 'session-config.json'), 'utf8').then(raw => parseSessionConfigPayload<{
      taskId?: string; reasoningEffortOverride?: string;
      providerSettings?: { chatModel?: string; reasoningEffort?: string };
    }>(raw)),
    readReassignmentProject(storage, employeeId, sessionPath),
    container.resolve(EmployeeManagementService).getAgent(employeeId, { skipProviderHydration: true }),
  ]);
  const model = text(context.model) ?? text(config?.providerSettings?.chatModel) ?? 'unknown';
  const legacy = config && !Object.prototype.hasOwnProperty.call(config, 'reasoningEffortOverride') && !(agent as { managedSource?: unknown } | undefined)?.managedSource
    ? text(config.providerSettings?.reasoningEffort) : undefined;
  const effort = text(config?.reasoningEffortOverride) ?? legacy ?? text(agent?.providerSettings?.reasoningEffort) ?? 'default';
  const current = await currentModelOwner(storage);
  if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId) throw Error('Incident account changed.');
  return storage.taskRuntime<string>('session.lifecycle.recordIncident', {
    id, ownerId: owner.ownerId, projectId: project?.groupId ?? null, employeeId, sessionId,
    taskId: context.taskId ?? text(config?.taskId) ?? null, model, effort, severity, summary, recordedAt: Date.now(),
  });
}

export function listChatIncidents(storage: FileStorageManager, ownerId: string, projectId: string) {
  return storage.taskRuntime<Incident[]>('session.lifecycle.listIncidents', { ownerId, projectId });
}
