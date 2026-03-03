import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { Circle, ListPlus } from 'lucide-react';

import { ToolRequestProps } from '../../shared';

/** Request preview for p1_system_add_todos - shows the items being added */
export const AddTodosRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const items: string[] = Array.isArray(args.items) ? args.items : [];
  const reason = args.x_aglit_ai_tool_reason;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-sky-300">
        <ListPlus size={12} />
        <span className="font-medium text-xs">{t('toolRequest.addTodos')}</span>
      </div>
      {reason && <div className="text-[10px] text-slate-400 italic">{reason}</div>}
      <div className="rounded border border-slate-700/60 bg-slate-900/60 px-2 py-1.5 space-y-1">
        <div className="text-[9px] text-slate-500 uppercase tracking-wide mb-1">
          {t('toolRequest.labels.count')}: {items.length}
        </div>
        {items.map((item, index) => (
          <div key={index} className="flex items-start gap-1.5 text-[10px]">
            <Circle size={10} className="text-slate-400 shrink-0 mt-0.5" />
            <span className="text-slate-300">{item}</span>
          </div>
        ))}
      </div>
    </div>
  );
});
AddTodosRequest.displayName = 'AddTodosRequest';
