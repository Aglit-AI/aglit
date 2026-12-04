import type { Ref } from 'react';
import type { SessionTodoItem } from '@aglit-ai/types';
import { useTypedTranslation } from '@/i18n';
import type { TaskCompletionStatus } from '../../../utils/persistedTaskTitle';
import { TaskCompletionIndicator } from '../../tasks/TaskCompletionIndicator';

export function TodoChecklistButton({ todos, taskId, taskCompletionStatus, completionPending, onClick, sizeClass, iconSize, buttonRef, expanded }: {
  todos?: readonly SessionTodoItem[];
  taskId?: string;
  taskCompletionStatus?: TaskCompletionStatus;
  completionPending?: boolean;
  onClick: () => void;
  sizeClass: string;
  iconSize: number;
  buttonRef?: Ref<HTMLButtonElement>;
  expanded?: boolean;
}) {
  const { t } = useTypedTranslation();
  const checklistTodos = (todos ?? []).filter(item => !item.type || item.type === 'todo');
  const resolvedTodos = checklistTodos.filter(
    item => item.status === 'completed' || item.status === 'cancelled',
  ).length;
  const todoProgress = checklistTodos.length ? resolvedTodos / checklistTodos.length : 0;

  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label={t('chat.viewChecklist')}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      title={t('chat.viewChecklist')}
      onClick={onClick}
      className="aglit-todo-button relative inline-flex items-center justify-center rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      <TaskCompletionIndicator
        taskId={taskId}
        taskCompletionStatus={taskCompletionStatus}
        completionPending={completionPending}
        progress={todoProgress}
        sizeClass={sizeClass}
        iconSize={iconSize}
        showChecklist
      />
    </button>
  );
}
