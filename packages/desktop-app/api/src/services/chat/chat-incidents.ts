import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { container } from 'tsyringe';
import { repositoryIdentity, type PipelineStepCompletion } from '@aglit-ai/pipeline-app/device-service';
import { projectRepositoryIdentity } from '../devices/project-pipeline-repository';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { getLocalSessionDeviceId, parseSessionConfigPayload } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { EmployeeManagementService } from '../agent/employee-management-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import { folderSync } from '../devices/folder-sync-service';
import { readReassignmentProject } from '../devices/task-reassignment-project';
import { projectPreferencePrincipal } from '../provider/project-preference-resolution';
import { currentModelOwner } from '../provider/user-model-connections';
import type { ToolExecutionContext } from '../tool/tool-provider-types';

type Severity = 'high' | 'low';
export type IncidentCount = { employeeId: string; model: string; effort: string; severity: Severity; count: number };
type Incident = {
  id: string; employeeId: string | null; sessionId: string | null; taskId: string | null;
  model: string | null; severity: Severity; summary: string; recordedAt: number;
};
type IncidentOwner = Awaited<ReturnType<typeof currentModelOwner>>;
type TeamProjectIncidentScope = { teamId: string; projectId: string; deviceId: string };

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;
const analyticsErrors = new Set(['provider_error', 'provider_quota_exceeded']);
const analyticsPlatforms = new Set(['web', 'ios', 'android']);
function readAnalyticsError(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Provide an aggregated GA4 error signal.');
  const input = value as Record<string, unknown>;
  const { code, platform, day } = input;
  if (Object.keys(input).length !== 3 || typeof code !== 'string' || !analyticsErrors.has(code) ||
      typeof platform !== 'string' || !analyticsPlatforms.has(platform) ||
      typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error('Only an allowlisted GA4 error code, platform, and report date are accepted.');
  const reportDate = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(reportDate.getTime()) || reportDate.toISOString().slice(0, 10) !== day) throw Error('Provide a valid GA4 report date.');
  return { code, platform, day };
}

async function assertIncidentOwner(storage: FileStorageManager, owner: IncidentOwner) {
  const current = await currentModelOwner(storage);
  if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId) throw Error('Incident account changed.');
}

export async function resolveTeamProjectIncidentScope(storage: FileStorageManager, owner: IncidentOwner,
  projectId: string, expectedTeamId: string): Promise<TeamProjectIncidentScope> {
  const deviceId = getLocalSessionDeviceId();
  const registry = await folderSync(storage).account.snapshot(true);
  const projects = registry.groups.filter(group => group.id === projectId && group.enabled && !group.deleted);
  const project = projects.length === 1 ? projects[0] : undefined;
  if (!project?.team_id || project.team_id !== expectedTeamId ||
    !registry.teams.some(team => team.team_id === project.team_id && team.device_ids.includes(deviceId))) {
    throw Error('The incident project is not available to this team on this computer.');
  }
  if (project.source.device_id !== deviceId) throw Error('Use the original project computer for team incidents.');
  await assertIncidentOwner(storage, owner);
  return { teamId: project.team_id, projectId, deviceId };
}

export async function pipelineIncidentProject(storage: FileStorageManager, owner: IncidentOwner, repositoryUrl: string) {
  const identity = repositoryIdentity(repositoryUrl);
  const deviceId = getLocalSessionDeviceId();
  const sync = folderSync(storage);
  const registry = await sync.account.snapshot();
  const records = await sync.engine.records();
  const matches: {teamId: string; projectId: string}[] = [];
  for (const project of registry.groups) {
    if (!project.team_id || !project.enabled || project.deleted || project.source.device_id !== deviceId ||
        !registry.teams.some(team => team.team_id === project.team_id && team.device_ids.includes(deviceId))) continue;
    const candidates = records.filter(({scope, folder}) => scope.ownerId === owner.ownerId &&
      folder.id === project.source.folder_id && scope.employeeId === project.source.employee_id &&
      folder.account_group_id === project.id && folder.team_id === project.team_id && folder.enabled && folder.role === 'share');
    const source = candidates.length === 1 ? candidates[0].folder.path : undefined;
    if (source && await projectRepositoryIdentity(source) === identity) {
      matches.push({ teamId: project.team_id, projectId: project.id });
    }
  }
  await assertIncidentOwner(storage, owner);
  return matches.length === 1 ? matches[0] : undefined;
}

export async function recordPipelineFailure(storage: FileStorageManager, owner: IncidentOwner, input: PipelineStepCompletion) {
  const project = input.scope.incidentProject;
  const recordedAt = Date.parse(input.completedAt);
  if (input.status !== 'failed' || !project || !Number.isFinite(recordedAt)) return;
  const scope = await resolveTeamProjectIncidentScope(storage, owner, project.projectId, project.teamId);
  const sourceKey = createHash('sha256').update(JSON.stringify([scope.deviceId, input.pipelineId, input.runId])).digest('hex');
  const step = /^[a-z0-9][a-z0-9._/-]{0,127}$/i.test(input.nodeKey) ? ` at ${input.nodeKey}` : '';
  return storage.taskRuntime<string>('session.lifecycle.recordTeamIncident', {
    ...scope, id: randomUUID(), ownerId: owner.ownerId, employeeId: input.scope.employeeId, sessionId: null,
    taskId: null, model: null, effort: null, causeTaskId: null, pipelineRunId: input.runId,
    severity: 'low', summary: `Pipeline step failed${step}. See the run for details.`, source: 'pipeline', sourceKey, recordedAt,
  });
}

export async function recordChatIncident(storage: FileStorageManager, args: Record<string, unknown>, context?: ToolExecutionContext) {
  const { severity } = args;
  const analytics = args.analytics_error === undefined ? undefined : readAnalyticsError(args.analytics_error);
  if (analytics && args.summary !== undefined) throw Error('Do not attach error text to an analytics signal.');
  const summary = analytics ? `GA4 error report: ${analytics.code} (${analytics.platform}, ${analytics.day}).` : text(args.summary);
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
  if (!project) throw Error('Record incidents from a registered project chat.');
  const record = {
    id, ownerId: owner.ownerId, projectId: project.groupId, employeeId, sessionId,
    taskId: context.taskId ?? text(config?.taskId) ?? null, model, effort, severity, summary, recordedAt: Date.now(),
  };
  if (analytics && !project.teamId) throw Error('Record GA4 errors from a registered team project.');
  if (project.teamId) {
    const scope = await resolveTeamProjectIncidentScope(storage, owner, project.groupId, project.teamId);
    const sourceIdentity = analytics ? ['ga4', analytics.code, analytics.platform, analytics.day] : [scope.deviceId, employeeId, sessionId, id];
    const sourceKey = createHash('sha256').update(JSON.stringify(sourceIdentity)).digest('hex');
    return storage.taskRuntime<string>('session.lifecycle.recordTeamIncident', {
      ...record, ...scope, id: randomUUID(), source: analytics ? 'custom' : 'chat', sourceKey, causeTaskId: null, pipelineRunId: null,
    });
  }
  const { registry, record: binding } = await folderSync(storage).account.admission(project.groupId);
  const registered = registry.groups.find(group => group.id === project.groupId);
  if (!registered || registered.team_id || registered.source.device_id !== getLocalSessionDeviceId() ||
      binding.scope.ownerId !== owner.ownerId || binding.folder.id !== registered.source.folder_id) {
    throw Error('Record incidents on the original project computer.');
  }
  await assertIncidentOwner(storage, owner);
  return storage.taskRuntime<string>('session.lifecycle.recordIncident', record);
}

export async function listChatIncidents(storage: FileStorageManager, owner: IncidentOwner, projectId: string, teamId?: string) {
  const scope = teamId ? await resolveTeamProjectIncidentScope(storage, owner, projectId, teamId) : undefined;
  const legacy = storage.taskRuntime<Incident[]>('session.lifecycle.listIncidents', { ownerId: owner.ownerId, projectId });
  if (!scope) return legacy;
  const [legacyIncidents, teamIncidents] = await Promise.all([legacy,
    storage.taskRuntime<Incident[]>('session.lifecycle.listTeamIncidents', { teamId: scope.teamId, projectId })]);
  return [...teamIncidents, ...legacyIncidents]
    .sort((left, right) => right.recordedAt - left.recordedAt || right.id.localeCompare(left.id)).slice(0, 200);
}

export async function taskCardIncidentScope(storage: FileStorageManager, context?: ToolExecutionContext) {
  const owner = await currentModelOwner(storage);
  if (projectPreferencePrincipal(owner, context).ownerId !== owner.ownerId) return undefined;
  const deviceId = getLocalSessionDeviceId();
  const registry = await folderSync(storage).account.snapshot().catch(() => undefined);
  const teamIds = new Set(registry?.teams.filter(team => team.device_ids.includes(deviceId)).map(team => team.team_id));
  const projects = (registry?.groups ?? []).flatMap(project =>
    project.enabled && !project.deleted && project.team_id && teamIds.has(project.team_id) && project.source.device_id === deviceId
      ? [{ teamId: project.team_id, projectId: project.id }]
      : []);
  await assertIncidentOwner(storage, owner);
  return { ownerId: owner.ownerId, projects };
}
