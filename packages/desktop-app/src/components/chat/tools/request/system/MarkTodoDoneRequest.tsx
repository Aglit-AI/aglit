import { memo } from 'react';

import { CheckCircle2, XCircle } from 'lucide-react';

import { ToolRequestProps } from '../../shared';

/** Request preview for p1_system_mark_todo_done */
export const MarkTodoDoneRequest = memo(({ args }: ToolRequestProps) => {
  const todoId = args.todoId || '';
  const proofViaTool = args.proofViaTool as { toolName?: string; id?: string } | undefined;
  const cancelledType = args.cancelledType;
  const cancelledReason = args.cancelledReason;
  const notes = args.notes;
  const reason = args.x_aglit_ai_tool_reason;

  const isCancelling = Boolean(cancelledType);

  return (
    <div className="space-y-3">
      <div
        className={`flex items-center gap-2 ${isCancelling ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isCancelling ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
        <span className="font-medium">{isCancelling ? 'Cancel Todo' : 'Mark Todo Done'}</span>
      </div>
      {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
      <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
        <div className="flex items-center gap-2 text-sm">
          <span className="text-slate-500">Todo ID:</span>
          <code className="px-2 py-0.5 rounded bg-slate-800 text-amber-300 font-mono text-xs">
            {todoId}
          </code>
        </div>
        {args.toolExecutionId && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Tool execution:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-emerald-300 font-mono text-xs">
              {String(args.toolExecutionId)}
            </code>
          </div>
        )}
        {proofViaTool && !args.toolExecutionId && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Proof tool:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-emerald-300 font-mono text-xs">
              {proofViaTool.toolName || proofViaTool.id || 'Tool execution'}
            </code>
          </div>
        )}
        {cancelledType && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Cancel type:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-rose-300 font-mono text-xs">
              {cancelledType}
            </code>
          </div>
        )}
        {cancelledReason && (
          <div className="flex items-start gap-2 text-sm">
            <span className="text-slate-500 shrink-0">Reason:</span>
            <span className="text-rose-300/80 text-xs">{cancelledReason}</span>
          </div>
        )}
        {notes && (
          <div className="flex items-start gap-2 text-sm">
            <span className="text-slate-500 shrink-0">Notes:</span>
            <span className="text-slate-300 text-xs">{notes}</span>
          </div>
        )}
      </div>
    </div>
  );
});
MarkTodoDoneRequest.displayName = 'MarkTodoDoneRequest';
