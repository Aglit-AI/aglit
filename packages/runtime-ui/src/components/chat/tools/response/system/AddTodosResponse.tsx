import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { ListChecks } from 'lucide-react';
import { ExpandableText } from '../../../../shared/ExpandableText';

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

/** Response preview for p1_todo action=add - shows the added todos */
export const AddTodosResponse = memo(({ args, result, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  // Extract typed output from execution._meta.result (first-party tools nest data here)
  const typedResult = extractTypedOutput<AddTodosToolOutput>(result, _meta);
  const argItems = Array.isArray(args.items)
    ? args.items.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  const success = !isError && (typedResult !== null || argItems.length > 0);
  const addedCount = typedResult?.addedCount ?? typedResult?.addedItems?.length ?? argItems.length;
  const summary = typedResult?.summary;
  const addedItems =
    typedResult?.addedItems ??
    argItems.map((content, index) => ({
      content,
      id: `arg-${index}`,
    }));

  return (
    <div className="space-y-1.5 tool-preview-text">
      <div className="flex items-center gap-1.5 tool-preview-text">
        <ListChecks size={12} />
        <span className="font-medium text-xs">
          {success
            ? t('toolResponse.addedTodos', { count: addedCount })
            : t('toolResponse.failedToAddTodos')}
        </span>
        {summary && (
          <span className="ml-auto text-[10px] tool-preview-secondary">
            {t('toolResponse.todoProgress', { completed: summary.completed, total: summary.total })}
          </span>
        )}
      </div>
      {addedItems.length > 0 ? (
        <div className="rounded border tool-preview-border tool-preview-raised px-2 py-1.5">
          <ul className="list-disc space-y-1 pl-4">
            {addedItems.slice(0, 10).map(item => (
              <li key={item.id} className="break-words text-[10px] tool-preview-text">
                <ExpandableText text={item.content || t('toolResponse.noContent')} title="To-do" />
              </li>
            ))}
          </ul>
          {addedItems.length > 10 ? (
            <div className="mt-1 text-[10px] tool-preview-secondary">
              {t('toolResponse.moreItems', { count: addedItems.length - 10 })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});
AddTodosResponse.displayName = 'AddTodosResponse';
