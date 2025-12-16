import { memo } from 'react';

import { Circle, ListPlus } from 'lucide-react';

import { ToolRequestProps } from '../../shared';

/** Request preview for p1_system_add_todos - shows the items being added */
export const AddTodosRequest = memo(({ args }: ToolRequestProps) => {
  const items: string[] = Array.isArray(args.items) ? args.items : [];
  const reason = args.x_aglit_ai_tool_reason;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-sky-300">
        <ListPlus size={16} />
        <span className="font-medium">Add Todos</span>
      </div>
      {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
      <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
        <div className="text-xs text-slate-500 uppercase tracking-wide mb-2">
          Adding {items.length} item{items.length !== 1 ? 's' : ''}
        </div>
        {items.map((item, index) => (
          <div key={index} className="flex items-start gap-2 text-sm">
            <Circle size={14} className="text-slate-400 shrink-0 mt-0.5" />
            <span className="text-slate-300">{item}</span>
          </div>
        ))}
      </div>
    </div>
  );
});
AddTodosRequest.displayName = 'AddTodosRequest';
