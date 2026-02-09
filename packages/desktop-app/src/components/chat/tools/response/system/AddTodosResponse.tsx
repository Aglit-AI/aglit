import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { ListChecks } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput } from '../../shared';

/** Actual tool output format from add-todos.ts */
interface AddTodosToolOutput {
  addedCount: number;
  addedItems: Array<{ id: string; content: string }>;
  summary: {
    total: number;
    pending: number;
    inProgress: number;
    completed: number;
    cancelled: number;
  };
}

/** Response preview for p1_system_add_todos - shows the added todos */
export const AddTodosResponse = memo(({ result, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  // Extract typed output from execution._meta.result (first-party tools nest data here)
  const typedResult = extractTypedOutput<AddTodosToolOutput>(result, _meta);
  const success = !isError && typedResult !== null;
  const addedCount = typedResult?.addedCount ?? 0;
  const summary = typedResult?.summary;
  const addedItems = typedResult?.addedItems ?? [];

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-emerald-300">
        <ListChecks size={12} />
        <span className="font-medium text-xs">
          {success
            ? t('toolResponse.addedTodos', { count: addedCount })
            : t('toolResponse.failedToAddTodos')}
        </span>
        {summary && (
          <span className="text-[10px] text-slate-400 ml-auto">
            {t('toolResponse.todoProgress', { completed: summary.completed, total: summary.total })}
          </span>
        )}
      </div>
      {addedItems.length > 0 ? (
        <div className="rounded border border-slate-700/60 bg-slate-900/60 px-2 py-1.5">
          <ul className="space-y-1">
            {addedItems.slice(0, 10).map(item => (
              <li key={item.id} className="text-[10px] text-slate-200 break-words">
                {item.content || (
                  <span className="italic text-slate-500">{t('toolResponse.noContent')}</span>
                )}
              </li>
            ))}
          </ul>
          {addedItems.length > 10 ? (
            <div className="mt-1 text-[10px] text-slate-500">
              {t('toolResponse.moreItems', { count: addedItems.length - 10 })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});
AddTodosResponse.displayName = 'AddTodosResponse';
