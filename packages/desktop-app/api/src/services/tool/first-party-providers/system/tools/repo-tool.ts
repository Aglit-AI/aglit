import { container } from 'tsyringe';
import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { validateGeneratedToolInput } from '../../../tool-input-schema-validation';
import type { FileStorageManager } from '../../../../core/file-storage-manager';
import { projectPreferences } from '../../../../provider/project-preferences';

// Each p1_repo action is the project page's checkout action of the same
// meaning, so agents get exactly the Review tab's owner, project path and
// safety checks (scripts/dev/merge-into-base.cjs, verify-merge-tree.cjs).
const projectActions = {
  status: 'inspect_dev_swarm_checkout',
  sync: 'sync_dev_swarm_checkout',
  check: 'check_dev_swarm_range',
  merge: 'merge_dev_swarm_range',
  rebuild_dev: 'rebuild_dev_runtime',
  stress_test: 'stress_test_dev_swarm',
} as const;

/** Safe integration in a shared project checkout. Policy: docs/agent-guidance/shared-checkout-concurrency.md */
export class RepoTool extends BaseTool {
  get id(): string { return 'p1_repo'; }
  get categories(): string[] { return ['Builder']; }

  async execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    if (!validateGeneratedToolInput(this.id, args).ok || !(args.action in projectActions))
      return this.createErrorResult('Invalid repository action or input.');
    if (!context?.employeeId) return this.createErrorResult('Use p1_repo from a chat with an employee on the project computer.');
    const action = args.action as keyof typeof projectActions;
    try {
      const result = await projectPreferences(container.resolve<FileStorageManager>('StorageManager'), {
        action: projectActions[action], employee_id: context.employeeId, path: args.path,
        ...(args.commit_sha ? { commit_sha: args.commit_sha } : {}), ...(args.team_id ? { team_id: args.team_id } : {}),
      }, context);
      return this.createSuccessResult({ action, success: true, result });
    } catch (error) {
      return this.createErrorResult(error instanceof Error ? error.message : 'The repository action failed.', { action });
    }
  }
}
