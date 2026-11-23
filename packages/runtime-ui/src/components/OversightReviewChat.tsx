import { lazy, Suspense, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { runtimeAPI } from '../api/runtime-api';
import { p1_todoTools } from '../generated/tool-client';
import { useTaskQueryIdentity } from '../hooks/useTaskQueryIdentity';
import MarkdownRenderer from './MarkdownRenderer';
import type { ReviewChat } from './approvalOversightModel';
import { normalizeTodos } from './chat/dialog/useChatTodo';
import { TodoChecklistButton } from './chat/shared/TodoChecklistButton';
import { resolveMessageContentText } from './chat/text/TextMessageItem';
import { TaskReviewCompletion } from './tasks/TaskReviewCompletion';
import { hasReviewableTodos } from './tasks/taskStatus';

const TodoListDialog = lazy(() => import('./chat/shared/TodoListDialog').then(module => ({ default: module.TodoListDialog })));

/** One Ready for Review task: the Employee's last message, its to-dos, and the chat's Looks Good! completion. */
export function OversightReviewChat({ row, onCompleted, onUnavailable }: {
  row: ReviewChat;
  onCompleted: () => void;
  onUnavailable?: () => void;
}) {
  const { deviceId, employeeId, sessionId, taskId } = row;
  const identity = useTaskQueryIdentity(deviceId);
  const [todosOpen, setTodosOpen] = useState(false);
  const [error, setError] = useState('');
  const lastMessage = useQuery({
    queryKey: ['notification-review-last-message', identity.key, deviceId, employeeId, sessionId],
    enabled: identity.ready, staleTime: 30_000, retry: false,
    queryFn: async ({ signal }) => {
      const response = await runtimeAPI.instance.getChat(sessionId, employeeId,
        { includeMessages: true, includeToolExecutions: false, messageLimit: 20, messageOffset: 0 }, deviceId,
        { revalidateAuthorization: true, signal, timeoutMs: 10_000 });
      const conversation = response.conversation;
      if (response.success === false || !conversation || conversation.id !== sessionId) throw new Error('The chat could not be loaded.');
      const messages = conversation.messages ?? [];
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        const text = message?.role === 'assistant' ? resolveMessageContentText(message.content).trim() : '';
        if (text) return text;
      }
      return '';
    },
  });
  const todos = useQuery({
    queryKey: ['notification-review-todos', identity.key, deviceId, employeeId, sessionId],
    enabled: identity.ready, staleTime: 30_000, retry: false,
    queryFn: async () => {
      const result = await p1_todoTools.todo({ action: 'view' }, 'Load session todos for review', {
        deviceId, employeeId, sessionId, source: 'user', userInitiated: true, persistExecution: false,
      });
      const data = result.success && result.data ? result.data as { todos?: unknown; items?: unknown } : null;
      const raw = Array.isArray(data?.todos) ? data.todos : data?.items;
      if (!Array.isArray(raw)) throw new Error('To-dos could not be loaded.');
      return normalizeTodos(raw);
    },
  });
  const checklist = (todos.data ?? []).filter(item => !item.type || item.type === 'todo');
  const resolved = checklist.filter(item => item.status === 'completed' || item.status === 'cancelled').length;
  const reviewable = hasReviewableTodos(checklist);
  useEffect(() => {
    if (todos.isSuccess && !reviewable) onUnavailable?.();
  }, [todos.isSuccess, reviewable, onUnavailable]);

  return <section className="min-w-0 space-y-2 rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] p-3">
    <h3 className="text-xs font-medium text-[var(--aglit-color-secondary)]">Last message from the Employee</h3>
    <div className="max-h-72 overflow-y-auto rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] px-3 py-2 text-sm text-[var(--aglit-color-text)]">
      {lastMessage.isPending ? <p role="status" className="text-[var(--aglit-color-secondary)]">Loading message…</p>
        : lastMessage.isError ? <p role="alert" className="text-[var(--aglit-color-danger)]">The last message could not be loaded.</p>
          : lastMessage.data ? <MarkdownRenderer content={lastMessage.data} />
            : <p className="text-[var(--aglit-color-secondary)]">No messages from the Employee yet.</p>}
    </div>
    <div className="flex items-center gap-2">
      <TodoChecklistButton todos={todos.data} sessionId={sessionId} dialogOpen={todosOpen}
        sizeClass="h-9 w-9 min-h-9 min-w-9 shrink-0 overflow-visible" iconSize={15}
        onClick={() => { setTodosOpen(true); void todos.refetch(); }} />
      <span className="text-xs text-[var(--aglit-color-secondary)]">
        {todos.isPending ? 'Loading to-dos…' : todos.isError ? 'To-dos could not be loaded.'
          : checklist.length ? `${resolved} of ${checklist.length} to-dos done` : 'No to-dos'}
      </span>
    </div>
    {taskId && reviewable && <TaskReviewCompletion taskId={taskId} employeeId={employeeId} deviceId={deviceId}
      onCompleted={onCompleted} onError={setError} />}
    {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
    {todosOpen && <Suspense fallback={null}>
      <TodoListDialog isOpen onClose={() => setTodosOpen(false)} todos={todos.data} sessionId={sessionId} />
    </Suspense>}
  </section>;
}
