import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { ListChecks } from 'lucide-react';

import { ToolRequestProps } from '../../shared';

/** Request preview for p1_system_view_todos */
export const ViewTodosRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const statusFilter = args.statusFilter;
  const includeProofs = args.includeProofs;
  const reason = args.x_aglit_ai_tool_reason;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-violet-300">
        <ListChecks size={12} />
        <span className="font-medium text-xs">{t('toolRequest.viewTodoList')}</span>
      </div>
      {reason && <div className="text-[10px] text-slate-400 italic">{reason}</div>}
      {(statusFilter || includeProofs !== undefined) && (
        <div className="rounded border border-slate-700/60 bg-slate-900/60 px-2 py-1.5 space-y-1">
          {statusFilter && (
            <div className="flex items-center gap-1.5 text-[10px]">
              <span className="text-slate-500">{t('toolRequest.labels.filter')}:</span>
              <code className="px-1.5 py-0.5 rounded bg-slate-800 text-violet-300 font-mono text-[9px]">
                {statusFilter}
              </code>
            </div>
          )}
          {includeProofs !== undefined && (
            <div className="flex items-center gap-1.5 text-[10px]">
              <span className="text-slate-500">{t('toolRequest.labels.includeProofs')}:</span>
              <span className="text-slate-300">
                {includeProofs ? t('common.status.enabled') : t('common.status.disabled')}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
ViewTodosRequest.displayName = 'ViewTodosRequest';
