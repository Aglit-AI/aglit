import { useRef } from 'react';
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

const pill = 'inline-flex shrink-0 items-center justify-center rounded-full border border-[var(--aglit-color-border)] text-[var(--aglit-color-secondary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--aglit-color-focus)] disabled:opacity-50';

/** The completion note that records the reviewer's rating after they accepted the work. */
export const ratingNote = (good: boolean) =>
  `${humanReviewCompletion.resolutionNote} Rating: ${good ? 'good job' : 'could be better'}.`;

/** Step 1: the reviewer checks the work and completes the task. */
export function ReviewVerify({ busy = false, onComplete, className = '' }: { busy?: boolean; onComplete(): void; className?: string }) {
  return <div className={`flex items-center gap-2 ${className}`}>
    <span className="min-w-0 flex-1 text-[0.625rem] text-[var(--aglit-color-text)] sm:text-[0.6875rem]">Can you verify this task is complete?</span>
    <button type="button" disabled={busy} onClick={onComplete}
      className="inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-full border border-[var(--aglit-color-primary)] bg-[var(--aglit-color-primary)] px-3 text-xs font-medium text-[var(--aglit-color-on-primary)] transition-colors hover:enabled:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--aglit-color-focus)] disabled:opacity-50">
      <Check size={13} aria-hidden="true" />{busy ? 'Completing…' : 'Complete'}
    </button>
  </div>;
}

/** Step 2, after completing: how good a job it did. */
export function ReviewRating({ busy = false, onRate, className = '' }: { busy?: boolean; onRate(good: boolean): void; className?: string }) {
  return <div className={`flex items-center gap-2 ${className}`}>
    <span className="min-w-0 flex-1 text-[0.625rem] text-[var(--aglit-color-text)] sm:text-[0.6875rem]">Completed. How good a job did it do?</span>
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
export function TaskReviewCompletion({ taskId, employeeId, deviceId, verified, onVerified, onCompleted, onError, className = '' }: {
  taskId: string;
  employeeId: string;
  deviceId?: string | null;
  /** The task is completed and the rating step is showing. */
  verified: boolean;
  onVerified: () => void;
  /** Rated (or the rating could not be saved); the review is over. */
  onCompleted?: () => void;
  onError?: (message: string) => void;
  className?: string;
}) {
  const reviewMutation = useUpdateTask(deviceId ? { deviceId } : undefined);
  const identity = useTaskQueryIdentity(deviceId);
  const loadSessionId = async () => {
    const result = await executeTool({ toolName: 'p1_task', args: { action: 'get', taskId },
      deviceId: deviceId || undefined, employeeId, persistExecution: false,
      x_aglit_ai_tool_reason: 'Load the reviewed task' });
    const data = result.success && result.data ? result.data as { task?: { chatSessionId?: string } } : null;
    return data?.task?.chatSessionId || null;
  };
  const proofQuery = useQuery({
    queryKey: ['task-review-proof', identity.key, deviceId, employeeId, taskId],
    enabled: identity.ready && !verified, staleTime: 30_000, retry: false,
    queryFn: async () => {
      const sessionId = await loadSessionId();
      if (!sessionId) return null;
      const response = await p1_todoTools.todo({ action: 'view' }, 'Load completion proof for review', {
        deviceId: deviceId || undefined, employeeId, sessionId, source: 'user',
        userInitiated: true, persistExecution: false,
      });
      const todos = response.success && response.data ? response.data as { todos?: unknown[]; items?: unknown[] } : null;
      const raw = todos?.todos ?? todos?.items;
      if (!Array.isArray(raw)) throw new Error('Completion proof could not be loaded.');
      return { sessionId, proofs: completionProofs(normalizeTodos(raw)) };
    },
  });

  const save = (updates: Record<string, unknown>) => reviewMutation.mutateAsync(
    { taskId, employeeId, deviceId: deviceId || undefined, updates } as Parameters<typeof reviewMutation.mutateAsync>[0]);
  const fail = (error: unknown) => onError?.(error instanceof Error ? error.message : 'Could not complete the task.');
  // Completing runs in the background: the reviewer moves on at once, and the rating waits for it.
  const completion = useRef<Promise<unknown> | null>(null);
  const complete = () => {
    if (completion.current) return;
    completion.current = (async () => {
      // Accepting the work closes its checklist first, so the completed task has no open todos.
      const sessionId = proofQuery.data?.sessionId ?? await loadSessionId();
      if (sessionId) {
        const scope = { deviceId: deviceId || undefined, employeeId, sessionId, source: 'user' as const, userInitiated: true };
        const checklist = await executeTool({ ...scope, toolName: 'p1_todo', args: { action: 'view', statusFilter: 'unresolved' }, x_aglit_ai_tool_reason: 'Read outstanding checklist items' });
        const items = checklist.success && Array.isArray(checklist.data?.items) ? checklist.data.items as { id: string; type?: string }[] : null;
        if (!items) throw new Error(checklist.error || 'Could not load the task checklist.');
        for (const item of items) {
          if (item.type && item.type !== 'todo') continue;
          const result = await executeTool({ ...scope, toolName: 'p1_todo', args: { action: 'mark_done', todoId: item.id, manualCompletion: true }, x_aglit_ai_tool_reason: 'Complete checklist item' });
          if (!result.success) throw new Error(result.error || 'Could not complete a checklist item.');
        }
      }
      await save(humanReviewCompletion);
    })();
    completion.current.catch(error => { completion.current = null; fail(error); });
    onVerified();
  };
  const rate = (good: boolean) => {
    const pending = completion.current ?? Promise.resolve();
    void pending.then(() => save({ resolutionNote: ratingNote(good) })).catch(fail);
    onCompleted?.();
  };
  return <div className={`space-y-2 rounded-xl border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] p-3 ${className}`}>
    {!verified && !!proofQuery.data?.proofs.length && (
      <CompletionProofGallery proofs={proofQuery.data.proofs} deviceId={deviceId} employeeId={employeeId} />
    )}
    {!verified && proofQuery.isError && <p role="alert" className="text-xs">Completion proof could not be loaded.</p>}
    {verified
      ? <ReviewRating onRate={rate} />
      : <ReviewVerify onComplete={complete} />}
  </div>;
}
