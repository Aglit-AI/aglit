import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { RequestHeader } from '../../components/BaseToolPreview';
import { ToolRequestProps } from '../../shared';

/** Request preview for p1_todo action=view */
export const ViewTodosRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const statusFilter = args.statusFilter;
  const includeProofs = args.includeProofs;
  const reason = args.x_aglit_ai_tool_reason;

  return (
    <div className="space-y-1.5">
      <RequestHeader title={t('toolRequest.viewTodoList')} reason={reason as string | undefined} />
      {(statusFilter || includeProofs !== undefined) && (
        <div className="space-y-1 rounded-md border border-neutral-200 bg-neutral-50 px-2 py-1.5">
          {statusFilter && (
            <div className="flex items-center gap-1.5 text-[10px]">
              <span className="text-neutral-500">{t('toolRequest.labels.filter')}:</span>
              <code className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-[9px] text-neutral-800">
                {statusFilter}
              </code>
            </div>
          )}
          {includeProofs !== undefined && (
            <div className="flex items-center gap-1.5 text-[10px]">
              <span className="text-neutral-500">{t('toolRequest.labels.includeProofs')}:</span>
              <span className="text-neutral-700">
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
