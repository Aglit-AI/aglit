import { useEffect, useRef, type Ref } from 'react';
import { Check, ListChecks } from 'lucide-react';
import type { SessionTodoItem } from '@aglit-ai/types';
import { useTypedTranslation } from '@/i18n';

/** Shows checklist progress and a completion check. Task chats use the saved task status. */
export function TodoChecklistButton({ todos, taskCompleted, sessionId, dialogOpen, onClick, sizeClass, iconSize, buttonRef, expanded }: {
  todos?: readonly SessionTodoItem[];
  taskCompleted?: boolean;
  sessionId: string;
  /** The splash waits while the checklist dialog is open. */
  dialogOpen: boolean;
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
  const showCompletionCheck = taskCompleted ?? todoProgress === 1;
  const completionSplashRef = useRef<SVGSVGElement>(null);
  const previousChecklistRef = useRef<{ sessionId: string; incomplete: boolean } | null>(null);
  const completionSplashPendingRef = useRef(false);
  const completionPending = !showCompletionCheck && (taskCompleted !== undefined || checklistTodos.length > 0);
  useEffect(() => {
    const previous = previousChecklistRef.current;
    previousChecklistRef.current = { sessionId, incomplete: completionPending };
    if (previous?.sessionId !== sessionId || !showCompletionCheck) {
      completionSplashPendingRef.current = false;
      return;
    }
    if (previous.incomplete) completionSplashPendingRef.current = true;
    if (dialogOpen || !completionSplashPendingRef.current) return;
    completionSplashPendingRef.current = false;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const splash = completionSplashRef.current?.animate(
      [
        { opacity: 0, transform: 'scale(0.64)' },
        { opacity: 1, transform: 'scale(0.95)', offset: 0.32 },
        { opacity: 0, transform: 'scale(1.18)' },
      ],
      { duration: 480, easing: 'ease-out' },
    );
    return () => splash?.cancel();
  }, [showCompletionCheck, completionPending, dialogOpen, sessionId]);

  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label={t('chat.viewChecklist')}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      title={t('chat.viewChecklist')}
      onClick={onClick}
      data-complete={showCompletionCheck ? 'true' : 'false'}
      className={`aglit-todo-button relative inline-flex ${sizeClass} items-center justify-center rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 `}
    >
      {!showCompletionCheck && (
        <svg viewBox="0 0 32 32" className="pointer-events-none absolute inset-0 h-full w-full -rotate-90" fill="none" aria-hidden="true">
          <circle cx="16" cy="16" r="14.5" stroke="currentColor" strokeWidth="2.5" className="aglit-todo-track" />
          {todoProgress > 0 && (
            <circle
              cx="16" cy="16" r="14.5" pathLength="1"
              stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"
              strokeDasharray={`${todoProgress} 1`}
              className="aglit-todo-progress transition-[stroke-dasharray] duration-300 motion-reduce:transition-none"
            />
          )}
        </svg>
      )}
      {showCompletionCheck ? <Check size={iconSize} aria-hidden="true" /> : <ListChecks size={iconSize} aria-hidden="true" />}
      {showCompletionCheck && (
        <svg
          ref={completionSplashRef}
          viewBox="0 0 32 32"
          className="pointer-events-none absolute inset-0 h-full w-full overflow-visible aglit-todo-progress opacity-0"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M16 -2v-4m0 40v4M-2 16h-4m40 0h4M3 3 0 0m29 3 3-3M3 29l-3 3m29-3 3 3" />
          <path d="M9 -1h.01M33 9h.01M23 33h.01M-1 23h.01" strokeWidth="2.5" />
        </svg>
      )}
    </button>
  );
}
