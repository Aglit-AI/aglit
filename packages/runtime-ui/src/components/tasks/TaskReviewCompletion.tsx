import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { executeTool } from '../../hooks/useToolsAPI';
import { useTaskQueryIdentity } from '../../hooks/useTaskQueryIdentity';
import { p1_todoTools } from '../../generated/tool-client';
import { normalizeTodos } from '../chat/dialog/useChatTodo';
import { CompletionProofGallery } from './InlineCompletionProof';
import { completionProofs } from './completionProofPreference';
import { Check, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useUpdateTask } from '../../hooks/useTasks';
import { humanReviewCompletion } from './taskStatus';

const pill = 'inline-flex shrink-0 items-center justify-center rounded-full border border-[var(--aglit-color-border)] text-[var(--aglit-color-secondary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 disabled:opacity-50';

/** The completion note that records the reviewer's rating after they accepted the work. */
export const ratingNote = (good: boolean) =>
  `${humanReviewCompletion.resolutionNote} Rating: ${good ? 'good job' : 'could be better'}.`;

/** Step 1: the reviewer checks the work and completes the task. */
export function ReviewVerify({ busy = false, onComplete, className = '' }: { busy?: boolean; onComplete(): void; className?: string }) {
  return <div className={`flex items-center gap-2 ${className}`}>
    <span className="min-w-0 flex-1 text-[0.625rem] text-[var(--aglit-color-text)] sm:text-[0.6875rem]">Can you verify this task is complete?</span>
    <button type="button" disabled={busy} onClick={onComplete}
      className={`${pill} h-8 gap-1 px-3 text-xs font-medium text-[var(--aglit-color-text)] hover:enabled:border-emerald-500/60 hover:enabled:bg-emerald-500/10 hover:enabled:text-emerald-600`}>
      <Check size={13} aria-hidden="true" />{busy ? 'Completing…' : 'Complete'}
    </button>
  </div>;
}

/** Step 2, after completing: how good a job it did. */
export function ReviewRating({ busy = false, onRate, className = '' }: { busy?: boolean; onRate(good: boolean): void; className?: string }) {
  return <div className={`flex items-center gap-2 ${className}`}>
    <span className="min-w-0 flex-1 text-sm text-[var(--aglit-color-text)]">Completed. How good a job did it do?</span>
    <button type="button" disabled={busy} onClick={() => onRate(true)} aria-label="Good job" title="Good job"
      className={`${pill} size-9 hover:enabled:border-emerald-500/60 hover:enabled:bg-emerald-500/10 hover:enabled:text-emerald-600`}>
      <ThumbsUp size={15} aria-hidden="true" />
    </button>
    <button type="button" disabled={busy} onClick={() => onRate(false)} aria-label="Could be better" title="Could be better"
      className={`${pill} size-9 hover:enabled:border-red-500/60 hover:enabled:bg-red-500/10 hover:enabled:text-[var(--aglit-color-danger)]`}>
      <ThumbsDown size={15} aria-hidden="true" />
    </button>
  </div>;
}

/**
 * Ready for review in a chat: Complete accepts the work, then a thumbs up or down
 * rates it. Saying what is wrong is just a message in the chat input below.
 */
export function TaskReviewCompletion({ taskId, employeeId, deviceId, onVerified, onCompleted, onError, className = '' }: {
  taskId: string;
  employeeId: string;
  deviceId?: string | null;
  /** The task is completed and the rating step is showing. */
  onVerified?: () => void;
  /** Rated (or the rating could not be saved); the review is over. */
  onCompleted?: () => void;
  onError?: (message: string) => void;
  className?: string;
}) {
  const reviewMutation = useUpdateTask(deviceId ? { deviceId } : undefined);
  const [verified, setVerified] = useState(false);
  const identity = useTaskQueryIdentity(deviceId);
  const proofQuery = useQuery({
    queryKey: ['task-review-proof', identity.key, deviceId, employeeId, taskId],
    enabled: identity.ready && !verified, staleTime: 30_000, retry: false,
    queryFn: async () => {
      const result = await executeTool({ toolName: 'p1_task', args: { action: 'get', taskId },
        deviceId: deviceId || undefined, employeeId, persistExecution: false,
        x_aglit_ai_tool_reason: 'Load the reviewed task proof' });
      const data = result.success && result.data ? result.data as { task?: { chatSessionId?: string } } : null;
      const sessionId = data?.task?.chatSessionId;
      if (!sessionId) return null;
      const response = await p1_todoTools.todo({ action: 'view' }, 'Load completion proof for review', {
        deviceId: deviceId || undefined, employeeId, sessionId, source: 'user',
        userInitiated: true, persistExecution: false,
      });
      const todos = response.success && response.data ? response.data as { todos?: unknown[]; items?: unknown[] } : null;
      const raw = todos?.todos ?? todos?.items;
      if (!Array.isArray(raw)) throw new Error('Completion proof could not be loaded.');
      return completionProofs(normalizeTodos(raw));
    },
  });

  const update = (updates: Record<string, unknown>, onSuccess: () => void) => reviewMutation.mutate(
    { taskId, employeeId, deviceId: deviceId || undefined, updates } as Parameters<typeof reviewMutation.mutate>[0],
    { onSuccess, onError: error => onError?.(error.message) });
  return <div className={`space-y-2 rounded-xl border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] p-3 ${className}`}>
    {!verified && !!proofQuery.data?.length && (
      <div className="h-[min(6rem,18dvh)] overflow-y-auto overscroll-contain [&>div]:my-0 [&_img]:max-h-[min(5.5rem,16dvh)] [&_video]:max-h-[min(5.5rem,16dvh)]">
        <CompletionProofGallery proofs={proofQuery.data} deviceId={deviceId} employeeId={employeeId} />
      </div>
    )}
    {!verified && proofQuery.isError && <p role="alert" className="text-xs">Completion proof could not be loaded.</p>}
    {verified
      ? <ReviewRating busy={reviewMutation.isPending} onRate={good => update({ resolutionNote: ratingNote(good) }, () => onCompleted?.())} />
      : <ReviewVerify busy={reviewMutation.isPending} onComplete={() => update(humanReviewCompletion, () => { setVerified(true); onVerified?.(); })} />}
  </div>;
}
