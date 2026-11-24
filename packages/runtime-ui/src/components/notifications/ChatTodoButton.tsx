import { lazy, Suspense, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { p1_todoTools } from '../../generated/tool-client';
import { useTaskQueryIdentity } from '../../hooks/useTaskQueryIdentity';
import { normalizeTodos } from '../chat/dialog/useChatTodo';
import { TodoChecklistButton } from '../chat/shared/TodoChecklistButton';

const TodoListDialog = lazy(() => import('../chat/shared/TodoListDialog').then(module => ({ default: module.TodoListDialog })));

/** The chat's to-do checklist and progress, so a person sees what was done before answering. Hidden when the chat has none. */
export function ChatTodoButton({ deviceId, employeeId, sessionId }: { deviceId: string; employeeId: string; sessionId: string }) {
  const identity = useTaskQueryIdentity(deviceId);
  const [open, setOpen] = useState(false);
  const todos = useQuery({
    queryKey: ['notification-chat-todos', identity.key, deviceId, employeeId, sessionId],
    enabled: identity.ready, staleTime: 30_000, retry: false,
    queryFn: async () => {
      const result = await p1_todoTools.todo({ action: 'view' }, 'Load session todos for a notification', {
        deviceId, employeeId, sessionId, source: 'user', userInitiated: true, persistExecution: false,
      });
      const data = result.success && result.data ? result.data as { todos?: unknown; items?: unknown } : null;
      const raw = Array.isArray(data?.todos) ? data.todos : data?.items;
      if (!Array.isArray(raw)) throw new Error('To-dos could not be loaded.');
      return normalizeTodos(raw);
    },
  });
  const checklist = (todos.data ?? []).filter(item => !item.type || item.type === 'todo');
  if (!checklist.length) return null;
  const resolved = checklist.filter(item => item.status === 'completed' || item.status === 'cancelled').length;
  return <span className="inline-flex shrink-0 items-center gap-1.5">
    <span className="tabular-nums">{resolved}/{checklist.length}</span>
    <TodoChecklistButton todos={todos.data} sessionId={sessionId} dialogOpen={open}
      sizeClass="h-7 w-7 min-h-7 min-w-7 shrink-0 overflow-visible" iconSize={13}
      onClick={() => { setOpen(true); void todos.refetch(); }} />
    {open && <Suspense fallback={null}>
      <TodoListDialog isOpen onClose={() => setOpen(false)} todos={todos.data} sessionId={sessionId} />
    </Suspense>}
  </span>;
}
