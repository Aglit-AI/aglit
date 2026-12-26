import { createHash } from 'node:crypto';
import { container } from 'tsyringe';
import type { CallToolResult } from '@aglit-ai/types';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { validateGeneratedToolInput } from '../../../tool-input-schema-validation';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { currentModelOwner } from '../../../../provider/user-model-connections';
import { folderSync } from '../../../../devices/folder-sync-service';
import { projectRepositoryIdentity } from '../../../../devices/project-pipeline-repository';
import { requestPrivateDevice } from '../../../../provider/remote-model-connection-client';
import { privateAccountDeviceChannel } from '../../../../remote/private-account-device-channel';
import { repositoryIdentity } from '@aglit-ai/pipeline-app/device-service';
import { getDevicePipelineRuntime, recentDevicePipelineStartupFailure, waitForDevicePipelineStartup } from '../../../../core/device-pipeline-runtime';

const reads = new Set(['list', 'get', 'list_runs', 'get_run', 'log']);

/** The admission hold of the repository behind a pipeline, when this computer no longer runs it. */
async function heldPipeline(args: Record<string, any>): Promise<string | undefined> {
  const pipelineId = args?.pipelineId ?? args?.pipeline_id;
  if (typeof pipelineId !== 'string' || !pipelineId) return undefined;
  try {
    const pipeline = await getDevicePipelineRuntime().getPipeline(pipelineId) as { admissionHold?: unknown };
    return typeof pipeline?.admissionHold === 'string' && pipeline.admissionHold ? pipeline.admissionHold.slice(0, 300) : undefined;
  } catch { return undefined; }
}

/** UI and agents use the same device-owned controller and ordinary tool admission.
 * Device/employee routing stays in the authenticated execution envelope. Account
 * identity is derived from the verified context, never pipeline tool arguments.
 */
export class PipelineTool extends BaseTool {
  get id(): string { return 'p1_pipeline'; }
  get categories(): string[] { return ['Builder']; }

  async execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    if (!validateGeneratedToolInput(this.id, args).ok)
      return this.createErrorResult('Invalid pipeline action or input.');
    const action = String(args.action);
    try {
      const storage = container.resolve<FileStorageManager>('StorageManager');
      const owner = await currentModelOwner(storage);
      const deviceId = getLocalSessionDeviceId();
      const caller = (context?.metadata?.remoteAuth as {userEmail?: unknown} | undefined)?.userEmail;
      const remote = context?.isRemoteSession === true || caller !== undefined || context?.publicApiAccessToken !== undefined;
      const conflictingUser = !!context?.userId && context.userId !== owner.ownerId;
      const matchingEmail = typeof caller === 'string' && !!owner.email &&
        caller.trim().toLowerCase() === owner.email.trim().toLowerCase();
      const matchingUser = !!context?.userId && context.userId === owner.ownerId;
      const canManage = !conflictingUser && !(context?.publicApiAccessToken && !context.userId) &&
        (remote ? matchingUser || matchingEmail : true);
      if (!reads.has(action) && !canManage)
        return this.createErrorResult('Pipeline management requires the authenticated account owner.');
      const assertCurrent = async () => {
        const current = await currentModelOwner(storage);
        if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId ||
            current.email !== owner.email || getLocalSessionDeviceId() !== deviceId)
          throw Error('Pipeline account or device changed. Refresh before continuing.');
      };
      if (reads.has(action)) await waitForDevicePipelineStartup();
      await assertCurrent();
      if (action === 'report_workflow_result') {
        const {getNativeTaskRunContext} = await import('../../../../provider/codex-runtime-tools');
        const native = getNativeTaskRunContext();
        if (!native || native.sessionId !== context?.sessionId || native.employeeId !== context?.employeeId ||
            native.taskRunId !== args.attempt_id) throw Error('Invalid current Pipeline workflow execution context');
        const {taskId,taskRunId:runId,taskRunOwnerId:ownerId} = native;
        const {createDevicePipelineAgentAdapter} = await import('../../../../core/device-pipeline-agent-adapter');
        const result = await createDevicePipelineAgentAdapter().reportWorkflowResult({
          attemptId:args.attempt_id,status:args.status,response:args.response,proof:args.proof,
          taskId,ownerId,sessionId:context.sessionId,employeeId:context.employeeId,
        });
        await assertCurrent();
        return this.createSuccessResult(result);
      }
      const service = getDevicePipelineRuntime();
      const permissions = { manage: canManage, cancelRun: canManage, cancelStep: canManage };
      const projectId = typeof args.project_id === 'string' ? args.project_id : undefined;
      const repositoryKey = (url: string) => createHash('sha256').update(repositoryIdentity(url)).digest('hex');
      let projectRepositoryKey: string | undefined;
      let projectSource = false;
      if (projectId) {
        if (!canManage || !context?.employeeId) throw Error('Pipeline project access requires the authenticated account owner.');
        const sync = folderSync(storage);
        const scope = await sync.scope(context.employeeId, deviceId);
        const registry = await sync.account.snapshot();
        const group = registry.groups.find(value => value.id === projectId && value.enabled && !value.deleted);
        const records = (await sync.engine.records()).filter(({ scope: candidate, folder }) =>
          candidate.ownerId === owner.ownerId && candidate.deviceId === scope.deviceId && candidate.employeeId === scope.employeeId &&
          folder.enabled && folder.account_group_id === projectId && folder.team_id === group?.team_id);
        const binding = records.length === 1 ? records[0] : undefined;
        if (!group || !binding || group.team_id &&
            !registry.teams.some(team => team.team_id === group.team_id && team.device_ids.includes(deviceId))) {
          throw Error('Pipeline project is unavailable on this computer.');
        }
        projectSource = group.source.device_id === deviceId && group.source.folder_id === binding.folder.id && binding.folder.role === 'share';
        if (action !== 'list' && !projectSource) throw Error('Pipeline project setup must run on the original project computer.');
        if (projectSource) {
          const directory = binding.folder.path;
          const repository = directory ? await projectRepositoryIdentity(directory) : undefined;
          if (repository) projectRepositoryKey = createHash('sha256').update(repository).digest('hex');
        } else {
          const source = registry.devices.find(peer => peer.device_id === group.source.device_id &&
            peer.identity_fingerprint === group.source.identity_fingerprint);
          if (!source) throw Error('Pipeline project source is unavailable.');
          // A runner without a repository cannot supply a project pipeline.
          // Only disclose an empty list here. All nonempty catalogs still
          // require the original source's verified repository identity.
          if (!(await service.listRepositories()).repositories.length) {
            await assertCurrent();
            return this.createSuccessResult({
              projectId, deviceId, pipelines: [], repositories: [], permissions, canRegisterProject: false,
            });
          }
          // The source admits only this computer's own enrolled key, never a shared team client key.
          const response = await requestPrivateDevice({ ...privateAccountDeviceChannel(storage, source), nativeDeviceOnly: true },
            'listFolderSyncCatalog', { version: 2, project_id: projectId }, AbortSignal.timeout(8000));
          if (!response.ok) {
            console.warn('[Pipelines] project source refused the repository check',
              { status: response.status, sourceDeviceId: source.device_id, projectId, deviceId });
            await response.body?.cancel();
            throw Error('Pipeline project source could not verify its repository.');
          }
          const data = await response.json() as { groups?: { id?: string; source?: typeof group.source }[]; repository_key?: string };
          if (data.groups?.length !== 1 || data.groups[0].id !== projectId ||
              data.groups[0].source?.device_id !== source.device_id ||
              data.groups[0].source.identity_fingerprint !== source.identity_fingerprint)
            throw Error('Pipeline project source changed. Refresh Projects.');
          if (typeof data.repository_key === 'string' && /^[a-f0-9]{64}$/.test(data.repository_key)) projectRepositoryKey = data.repository_key;
        }
        await assertCurrent();
        if (action === 'list' && !projectRepositoryKey) return this.createSuccessResult({
          projectId, deviceId, pipelines: [], repositories: [], permissions, canRegisterProject: false,
        });
        if (action !== 'list') {
          if (!projectRepositoryKey || repositoryKey(args.repositoryUrl) !== projectRepositoryKey)
            throw Error('Pipeline project repository does not match the registered checkout.');
          if ((await service.listRepositories()).repositories.some(repo =>
            repo.admissionHold && repositoryKey(repo.repositoryUrl) === projectRepositoryKey))
            throw Error('Pipeline project is already assigned to another controller.');
        }
      }
      // A chat (its tool calls, or its CLI with AGLIT_SESSION_ID) or a Pipeline
      // workflow task is an agent; the Console and a terminal outside any chat are
      // the account owner acting directly. Recorded on every cancel.
      const {getNativeTaskRunContext: nativeTask} = await import('../../../../provider/codex-runtime-tools');
      const chatSession = typeof context?.sessionId === 'string' && context.sessionId && context.sessionId !== 'hidden'
        ? context.sessionId : undefined;
      const agent = chatSession !== undefined || !!nativeTask();
      const actor = { kind: agent ? 'agent' as const : 'person' as const, ...(owner.email ? { email: owner.email } : {}),
        ...(agent && (chatSession ?? nativeTask()?.sessionId) ? { sessionId: chatSession ?? nativeTask()?.sessionId } : {}),
        ...(typeof context?.employeeId === 'string' && context.employeeId ? { employeeId: context.employeeId } : {}),
        via: remote ? 'remote' : 'local' };
      const requesterSession = agent && actor.sessionId ? { requestedBySession: actor.sessionId } : {};
      let result: unknown;
      switch (action) {
        case 'list': {
          const selection = projectId && projectRepositoryKey ? { projectId, repositoryKey: projectRepositoryKey } : undefined;
          const { repositories } = await service.listRepositories(selection);
          const listing = await service.listPipelines(canManage ? { deviceId, ownerId: owner.ownerId } : undefined, selection);
          // A large listing can be truncated in the model context. Keep the scoped count up front.
          result = {
            pipelineCount: listing.pipelines.length,
            ...listing,
            repositories,
            ...(projectId ? { projectId, canRegisterProject: projectSource && canManage } : {}), deviceId, permissions,
          };
          break;
        }
        case 'get': result = await service.getPipeline(args.pipelineId); break;
        case 'list_runs': result = await service.listRuns(args.pipelineId,
          { limit: 20, ...(args.before !== undefined ? { before: args.before } : {}) }); break;
        case 'get_run': result = await service.getRun(args.pipelineId, args.runId); break;
        case 'log': result = await service.getCommandLog(args.pipelineId, args.runId, args.commandId, args.attemptId); break;
        case 'inspect_repository': result = await service.inspectRepository({ repositoryUrl: args.repositoryUrl, branch: args.branch }); break;
        case 'register_repository': result = await service.registerRepository({ repositoryUrl: args.repositoryUrl,
          branch: args.branch, name: args.name, configPath: args.configPath, sourceCommit: args.sourceCommit, ...(projectId ? { projectId } : {}) }); break;
        case 'set_admission_hold': result = await service.setAdmissionHold(args.repositoryId, args.reason); break;
        case 'release_admission_hold': result = await service.releaseAdmissionHold(args.repositoryId,
          { expectedRevision: args.expectedRevision, expectedHold: args.expectedHold }); break;
        case 'set_gate': result = await service.setGate(args.pipelineId, args.commandId, args.enabled, args.expectedRevision); break;
        case 'promote': {
          if (!owner.email) throw Error('Pipeline management requires the authenticated account owner.');
          const releases = args.releases ?? [{pipeline_id:args.pipeline_id,run_id:args.run_id,
            source_commit:args.source_commit,expected_revision:args.expected_revision}];
          if (new Set(releases.map((release: {pipeline_id: string}) => release.pipeline_id)).size !== releases.length)
            throw Error('Invalid duplicate pipeline in promotion request');
          const outcomes = [];
          for (const release of releases) {
            await assertCurrent();
            try {
              const promoted = await service.promoteRun(release.pipeline_id, {runId:release.run_id,sourceCommit:release.source_commit,
                environment:args.environment,expectedRevision:release.expected_revision,requestId:args.request_id,requestedBy:owner.email,
                ...requesterSession});
              if (!args.releases) result = promoted;
              else outcomes.push({...release,status:'approved'});
            } catch (error: any) {
              if (!args.releases) throw error;
              outcomes.push({...release,status:error?.code === 'PIPELINE_CONFLICT' ? 'blocked' : 'unknown',
                error:error?.code === 'PIPELINE_CONFLICT' ? error.message : 'Promotion outcome is unconfirmed; inspect the original run before retrying.'});
            }
          }
          if (args.releases) result = {request_id:args.request_id,environment:args.environment,
            approved:outcomes.every(outcome => outcome.status === 'approved'),releases:outcomes};
          break;
        }
        case 'deploy': {
          if (!owner.email) throw Error('Pipeline management requires the authenticated account owner.');
          // Bypassing the workflow is a person's decision. A Pipeline workflow
          // task can never request it; other callers still pass tool approval.
          // A hotfix is a Production release a person starts (G1, 2026-12-17).
          if (args.bypass === true || args.hotfix === true) {
            const {getNativeTaskRunContext} = await import('../../../../provider/codex-runtime-tools');
            if (getNativeTaskRunContext()) throw Error('Pipeline management requires a person to ' + (args.hotfix === true ? 'start a hotfix.' : 'bypass a workflow.'));
          }
          result = await service.deployCandidate(args.pipelineId, { stage: args.stage, sourceCommit: args.sourceCommit,
            expectedRevision: args.expectedRevision, requestId: args.requestId, requestedBy: owner.email, ...requesterSession,
            ...(args.bypass !== undefined ? { bypass: args.bypass } : {}), ...(args.reason !== undefined ? { reason: args.reason } : {}),
            ...(args.rebuild !== undefined ? { rebuild: args.rebuild } : {}), ...(args.hotfix !== undefined ? { hotfix: args.hotfix } : {}) });
          break;
        }
        case 'retry_command':
          result = await service.retryCommand(args.pipelineId, args.runId, args.commandId, args.attemptId, args.expectedCurrentRunId);
          break;
        case 'cancel_run': result = await service.cancelRun(args.pipelineId, args.runId, actor); break;
        case 'cancel_command': result = await service.cancelCommand(args.pipelineId, args.runId, args.commandId, args.expectedAttemptId, actor); break;
        case 'request_run':
          if (!owner.email) throw Error('Pipeline management requires the authenticated account owner.');
          result = await service.requestRun(args.pipelineId, { requestedBy: owner.email, requestId: args.requestId,
            sourceCommit: args.sourceCommit, expectedRunId: args.expectedRunId }); break;
        default: return this.createErrorResult('Unknown pipeline action.');
      }
      await assertCurrent();
      return this.createSuccessResult(result);
    } catch (error: any) {
      const reason = String(error?.message ?? error).slice(0, 300);
      const notFound = error?.code === 'ENOENT' || /(?:Pipeline|Repository|run|attempt|command) (?:record )?not found/i.test(error?.message || '');
      const outcome = error?.code === 'PIPELINE_CONFLICT' ? 'conflict'
        : error?.code === 'PIPELINE_STARTING' || /Another pipeline service owns|verified handoff/.test(error?.message || '') ? 'controller_unavailable'
        : notFound ? 'not_found'
        : /^(?:Invalid |Repository must |Unknown history cursor|Unsupported pipeline|Pipeline account or device changed|Pipeline management requires|Pipeline project)/.test(error?.message || '') ? 'refused'
        : 'unconfirmed';
      // A computer whose repository is held (the controller moved, e.g. Agle to Mike)
      // keeps that pipeline's old records, so a newer run is "not found" here.
      const hold = outcome === 'not_found' || outcome === 'unconfirmed' ? await heldPipeline(args) : undefined;
      // Every refusal names the operation, its outcome and the exact ids, so the
      // log says what failed. The controller worker log keeps any unconfirmed cause.
      console.warn('[Pipelines] pipeline tool operation failed', {
        action: args?.action, outcome, pipelineId: args?.pipelineId ?? args?.pipeline_id,
        runId: args?.runId ?? args?.run_id, commandId: args?.commandId, attemptId: args?.attemptId ?? args?.expectedAttemptId,
        stage: args?.stage, environment: args?.environment, sourceCommit: args?.sourceCommit ?? args?.source_commit,
        requestId: args?.requestId ?? args?.request_id, repositoryId: args?.repositoryId, projectId: args?.project_id,
        code: error?.code, reason, ...(hold ? { admissionHold: hold } : {}),
        ...(outcome === 'unconfirmed' ? { evidence: 'pipelines/controller-worker.log' } : {}),
      });
      if (hold) return this.createErrorResult(`This computer does not run this pipeline (${hold}); its records here are not live. ` +
        'Run the command on the computer that runs it; the aglit pipelines CLI forwards it there.', { code: 'PIPELINE_HELD' });
      if (outcome === 'conflict') return this.createErrorResult(error.message, { code: 'PIPELINE_CONFLICT' });
      if (outcome === 'controller_unavailable') {
        // "During startup or handoff" was also the answer on a computer whose controller had failed
        // to start for days. Say so, with the reason, when the last start attempt failed.
        const startFailure = recentDevicePipelineStartupFailure();
        return this.createErrorResult(startFailure
          ? `Pipeline controller on this computer has not started: ${startFailure.slice(0, 200)}. It keeps retrying on its own; the cause is in its main log and pipelines/controller-worker.log.`
          : 'Pipeline controller is unavailable during startup or handoff. Inspect its saved state before retrying.');
      }
      if (outcome === 'not_found') return this.createErrorResult('Pipeline record not found.');
      if (outcome === 'refused') return this.createErrorResult(error.message);
      return this.createErrorResult('Pipeline operation could not be completed. Refresh to inspect its saved state.');
    }
  }
}
