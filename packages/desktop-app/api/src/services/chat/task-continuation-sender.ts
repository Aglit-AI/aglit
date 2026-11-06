import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { getTaskContinuationAuthor, type TaskContinuationAuthor } from './task-continuation-author';

export type TaskContinuationSender = {
  author?: TaskContinuationAuthor;
  userMetadata?: {
    userInitiated: true;
    remoteAuth?: { userEmail: string };
    localSdkOperator?: true;
  };
};

/** Carry trusted caller provenance separately from the receiving run's ownership.
 * The persisted requester is never evidence that they sent this continuation.
 */
export async function resolveTaskContinuationSender(
  context: ToolExecutionContext | undefined,
  getAgent: (id: string) => Promise<{ name?: string } | null | undefined>,
  getOrigin?: (context?: ToolExecutionContext) => Promise<TaskContinuationAuthor['origin']>
): Promise<TaskContinuationSender> {
  const author = getTaskContinuationAuthor(context);
  if (author) return { author };
  if (context?.metadata?.userInitiated === true || context?.metadata?.localSdkOperator === true) {
    const remoteAuth = context.metadata.remoteAuth as { userEmail?: unknown } | undefined;
    const email = typeof remoteAuth?.userEmail === 'string' ? remoteAuth.userEmail.trim() : '';
    return {
      userMetadata: {
        userInitiated: true,
        ...(email ? { remoteAuth: { userEmail: email } } : {}),
        ...(context.metadata.localSdkOperator === true ? { localSdkOperator: true } : {}),
      },
    };
  }
  const sourceEmployeeId = context?.employeeId?.trim();
  if (!sourceEmployeeId) {
    return { author: { kind: 'agent', id: 'task-runtime', displayName: 'Task runtime' } };
  }
  const profile = await getAgent(sourceEmployeeId);
  const origin = await getOrigin?.(context);
  return {
    author: {
      kind: 'agent',
      id: sourceEmployeeId,
      displayName: profile?.name?.trim() || sourceEmployeeId,
      ...(origin ? { origin } : {}),
    },
  };
}
