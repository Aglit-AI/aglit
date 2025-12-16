import { memo } from 'react';

import { ListChecks } from 'lucide-react';

import { ToolRequestProps } from '../../shared';

/** Request preview for p1_system_view_todos */
export const ViewTodosRequest = memo(({ args }: ToolRequestProps) => {
  const statusFilter = args.statusFilter;
  const includeProofs = args.includeProofs;
  const reason = args.x_aglit_ai_tool_reason;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-violet-300">
        <ListChecks size={16} />
        <span className="font-medium">View Todo List</span>
      </div>
      {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
      {(statusFilter || includeProofs !== undefined) && (
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
          {statusFilter && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">Filter:</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-violet-300 font-mono text-xs">
                {statusFilter}
              </code>
            </div>
          )}
          {includeProofs !== undefined && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">Include proofs:</span>
              <span className="text-slate-300">{includeProofs ? 'Yes' : 'No'}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
ViewTodosRequest.displayName = 'ViewTodosRequest';
