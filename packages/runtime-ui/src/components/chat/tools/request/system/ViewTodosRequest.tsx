import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { RequestHeader } from '../../components/BaseToolPreview';
import { ToolRequestProps } from '../../shared';

/** Request preview for p1_todo action=view */
export const ViewTodosRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const statusFilter = args.statusFilter;
  const reason = args.x_aglit_ai_tool_reason;

  return (
    <div className="space-y-1.5">
      <RequestHeader title={t('toolRequest.viewTodoList')} reason={reason as string | undefined} />
      {statusFilter && (
        <div className="space-y-1 rounded-md border tool-preview-border tool-preview-raised px-2 py-1.5">
          {statusFilter && (
            <div className="flex items-center gap-1.5 text-[10px]">
              <span className="tool-preview-secondary">{t('toolRequest.labels.filter')}:</span>
              <code className="rounded tool-preview-code-surface px-1.5 py-0.5 font-mono text-[9px] tool-preview-code-text">
                {statusFilter}
              </code>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
ViewTodosRequest.displayName = 'ViewTodosRequest';
