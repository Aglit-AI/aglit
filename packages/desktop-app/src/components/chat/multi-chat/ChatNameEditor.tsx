import { useEffect, useState } from 'react';

import { useQueryClient } from '@tanstack/react-query';

import { usePersistedTaskMetadata } from '../../../hooks/usePersistedTaskTitle';
import { useUpdateTask } from '../../../hooks/useTasks';
import { executeTool } from '../../../hooks/useToolsAPI';
import type { MiniChatDescriptor } from '../../../stores/webChatDockStore';
import { propagateChatTitle } from '../../../utils/chatTitlePropagation';

export function ChatNameEditor({ chat }: { chat: MiniChatDescriptor }) {
  const [name, setName] = useState(chat.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const queryClient = useQueryClient();
  const metadata = usePersistedTaskMetadata(chat);
  const updateTask = useUpdateTask(
    chat.deviceId && chat.workspaceId
      ? { deviceId: chat.deviceId, workspaceId: chat.workspaceId, agentId: chat.agentId }
      : undefined
  );
  const label =
    metadata.data?.kind === 'project' || metadata.data?.project?.isSelf
      ? 'Project name'
      : metadata.data?.kind === 'task' || chat.taskId
        ? 'Task name'
        : 'Chat name';
  useEffect(() => setName(chat.title), [chat.title, chat.sessionId]);
  const save = async () => {
    const title = name.trim();
    if (!title || busy) return;
    setBusy(true);
    setError('');
    try {
      if (chat.taskId) {
        await updateTask.mutateAsync({ taskId: chat.taskId, updates: { name: title } });
      } else {
        const result = await executeTool({
          toolName: 'p1_chat',
          agentId: chat.agentId,
          deviceId: chat.deviceId ?? undefined,
          args: { action: 'rename', session_id: chat.sessionId, agent_id: chat.agentId, title },
          x_aglit_ai_tool_reason: 'UI: Rename chat',
          x_aglit_ai_risk_score: 40,
        });
        if (!result.success) throw new Error(result.error || 'Could not save chat name.');
      }
      propagateChatTitle(chat.sessionId, chat.agentId, title, chat.taskId, chat);
      void queryClient.invalidateQueries({ queryKey: ['tasks', 'display-title'] });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save name.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={event => {
        event.preventDefault();
        void save();
      }}
      className="mb-4 border-b pb-4"
    >
      <label className="block text-xs font-semibold" htmlFor={`chat-name-${chat.sessionId}`}>
        {label}
      </label>
      <div className="mt-2 flex gap-2">
        <input
          id={`chat-name-${chat.sessionId}`}
          value={name}
          onChange={event => setName(event.target.value)}
          disabled={busy}
          className="h-10 min-w-0 flex-1 rounded-lg border bg-white px-3 text-xs"
        />
        <button
          type="submit"
          disabled={busy || !name.trim() || name.trim() === chat.title.trim()}
          className="rounded-lg bg-neutral-950 px-3 text-xs font-semibold text-white disabled:opacity-40"
        >
          {busy ? 'Saving…' : 'Save name'}
        </button>
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-xs text-rose-700">
          {error}
        </p>
      ) : null}
    </form>
  );
}
