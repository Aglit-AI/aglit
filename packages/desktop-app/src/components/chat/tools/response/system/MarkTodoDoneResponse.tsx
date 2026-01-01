import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { CheckCircle2, XCircle } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput } from '../../shared';

/** Actual tool output format from mark-todo-done.ts */
interface MarkTodoDoneToolOutput {
  todoId: string;
  content: string;
  status: string;
  // For completed items
  proof?: {
    id: string;
    toolName: string;
    displayName?: string;
  };
  // For cancelled items
  cancelledType?: string;
  cancelledReason?: string;
}

/** Response preview for p1_system_mark_todo_done - shows success/failure */
export const MarkTodoDoneResponse = memo(({ args, result, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  // Extract typed output from execution._meta.result (first-party tools nest data here)
  const typedResult = extractTypedOutput<MarkTodoDoneToolOutput>(result, _meta);

  const success = !isError && typedResult !== null;
  const todoId = typedResult?.todoId || args.todoId || '';
  const content = typedResult?.content;
  const status = typedResult?.status || (args.cancelledType ? 'cancelled' : 'completed');
  const isCancelled = status === 'cancelled' || typedResult?.cancelledType !== undefined;

  return (
    <div className="space-y-3">
      <div
        className={`flex items-center gap-2 ${success ? (isCancelled ? 'text-rose-300' : 'text-emerald-300') : 'text-rose-300'}`}
      >
        {success ? (
          isCancelled ? (
            <XCircle size={16} />
          ) : (
            <CheckCircle2 size={16} />
          )
        ) : (
          <XCircle size={16} />
        )}
        <span className="font-medium">
          {success
            ? isCancelled
              ? t('toolResponse.todoCancelled')
              : t('toolResponse.todoCompleted')
            : t('toolResponse.failedToUpdateTodo')}
        </span>
      </div>
      <div
        className={`rounded-lg border px-4 py-3 space-y-2 ${success ? (isCancelled ? 'border-rose-500/30 bg-rose-500/5' : 'border-emerald-500/30 bg-emerald-500/5') : 'border-rose-500/30 bg-rose-500/5'}`}
      >
        {content && <div className="text-sm text-slate-300">{content}</div>}
        <div className="flex items-center gap-2 text-sm">
          <span className="text-slate-500">{t('toolResponse.id')}:</span>
          <code className="px-2 py-0.5 rounded bg-slate-800 text-amber-300 font-mono text-xs">
            {todoId}
          </code>
          <span
            className={`ml-auto text-xs ${success ? (isCancelled ? 'text-rose-300' : 'text-emerald-300') : 'text-rose-300'}`}
          >
            {status}
          </span>
        </div>
      </div>
    </div>
  );
});
MarkTodoDoneResponse.displayName = 'MarkTodoDoneResponse';
