import { container } from 'tsyringe';
import type { CallToolResult } from '@aglit-ai/types';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { validateGeneratedToolInput } from '../../../tool-input-schema-validation';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { currentModelOwner } from '../../../../provider/user-model-connections';
import { getDevicePipelineRuntime, waitForDevicePipelineStartup } from '../../../../core/device-pipeline-runtime';

const reads = new Set(['list', 'get', 'list_runs', 'get_run', 'log']);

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
      const caller = context?.metadata?.remoteAuth?.userEmail;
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
      const service = getDevicePipelineRuntime();
      let result: unknown;
      switch (action) {
        case 'list': result = { ...await service.listPipelines(canManage ? { deviceId, ownerId: owner.ownerId } : undefined),
          ...await service.listRepositories(),
          deviceId, permissions: { manage: canManage, cancelRun: canManage, cancelStep: canManage } }; break;
        case 'get': result = await service.getPipeline(args.pipelineId); break;
        case 'list_runs': result = await service.listRuns(args.pipelineId,
          { limit: 20, ...(args.before !== undefined ? { before: args.before } : {}) }); break;
        case 'get_run': result = await service.getRun(args.pipelineId, args.runId); break;
        case 'log': result = await service.getCommandLog(args.pipelineId, args.runId, args.commandId, args.attemptId); break;
        case 'inspect_repository': result = await service.inspectRepository({ repositoryUrl: args.repositoryUrl, branch: args.branch }); break;
        case 'register_repository': result = await service.registerRepository({ repositoryUrl: args.repositoryUrl,
          branch: args.branch, name: args.name, configPath: args.configPath, sourceCommit: args.sourceCommit }); break;
        case 'release_admission_hold': result = await service.releaseAdmissionHold(args.repositoryId,
          { expectedRevision: args.expectedRevision, expectedHold: args.expectedHold }); break;
        case 'set_gate': result = await service.setGate(args.pipelineId, args.commandId, args.enabled, args.expectedRevision); break;
        case 'promote':
          if (!owner.email) throw Error('Pipeline management requires the authenticated account owner.');
          result = await service.promoteRun(args.pipeline_id, {runId:args.run_id,sourceCommit:args.source_commit,
            environment:args.environment,expectedRevision:args.expected_revision,requestId:args.request_id,requestedBy:owner.email}); break;
        case 'retry_command': result = await service.retryCommand(args.pipelineId, args.runId, args.commandId, args.attemptId); break;
        case 'cancel_run': result = await service.cancelRun(args.pipelineId, args.runId); break;
        case 'cancel_command': result = await service.cancelCommand(args.pipelineId, args.runId, args.commandId, args.expectedAttemptId); break;
        case 'request_run':
          if (!owner.email) throw Error('Pipeline management requires the authenticated account owner.');
          result = await service.requestRun(args.pipelineId, { requestedBy: owner.email, requestId: args.requestId,
            sourceCommit: args.sourceCommit, expectedRunId: args.expectedRunId }); break;
        default: return this.createErrorResult('Unknown pipeline action.');
      }
      await assertCurrent();
      return this.createSuccessResult(result);
    } catch (error: any) {
      if (error?.code === 'PIPELINE_CONFLICT')
        return this.createErrorResult(error.message, { code: 'PIPELINE_CONFLICT' });
      if (error?.code === 'PIPELINE_STARTING' || /Another pipeline service owns|verified handoff/.test(error?.message || ''))
        return this.createErrorResult('Pipeline controller is unavailable during startup or handoff. Inspect its saved state before retrying.');
      if (error?.code === 'ENOENT' || /(?:Pipeline|Repository|run|attempt|command) (?:record )?not found/i.test(error?.message || ''))
        return this.createErrorResult('Pipeline record not found.');
      if (/^(?:Invalid |Repository must |Unknown history cursor|Unsupported pipeline|Pipeline account or device changed|Pipeline management requires)/.test(error?.message || ''))
        return this.createErrorResult(error.message);
      return this.createErrorResult('Pipeline operation could not be completed. Refresh to inspect its saved state.');
    }
  }
}
