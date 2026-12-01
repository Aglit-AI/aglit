import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { executeTool } from '../../../hooks/useToolsAPI';

type ConversationType = 'chat' | 'task';

/** The Type row of the chat Settings list. */
export function SessionTypeTab({
  sessionId, employeeId, deviceId, kind, loading, onSaved,
}: {
  sessionId?: string | null;
  taskId?: string;
  employeeId?: string | null;
  deviceId?: string | null;
  kind: ConversationType | 'project';
  loading: boolean;
  onSaved: (taskId?: string) => void;
}) {
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const changeType = async (type: ConversationType) => {
    if (!sessionId || !employeeId || saving || loading || type === kind) return;
    setSaving(true);
    setSaved(false);
    setError('');
    try {
      const result = await executeTool({
        toolName: 'p1_chat',
        args: { action: 'set_type', session_id: sessionId, employee_id: employeeId, type },
        sessionId,
        employeeId,
        ...(deviceId ? { deviceId } : {}),
        x_aglit_ai_tool_reason: 'Save conversation type from Settings',
      });
      if (!result.success) throw new Error(result.error || 'Unable to save type.');
      const data = result.data as { task_id?: string } | undefined;
      onSaved(data?.task_id);
      await queryClient.invalidateQueries({ queryKey: ['tasks'] });
      setSaved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save type.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <label htmlFor="conversation-type" className="block text-xs font-semibold text-neutral-950">Type</label>
        <p className="text-[11px] leading-5 text-neutral-500">
          {saving ? 'Saving…' : saved ? 'Saved' : kind === 'chat'
            ? 'A conversation. Switch to Task to track it on the board.'
            : 'Tracked on the Tasks board.'}
        </p>
        {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}
      </div>
      <select
        id="conversation-type"
        value={kind === 'chat' ? 'chat' : 'task'}
        disabled={loading || saving || !sessionId || !employeeId}
        onChange={event => void changeType(event.target.value as ConversationType)}
        className="min-h-9 w-full rounded-lg border border-neutral-300 bg-white px-3 text-xs text-neutral-950 disabled:opacity-60 sm:w-40"
      >
        <option value="chat">Chat</option>
        <option value="task">Task</option>
      </select>
    </div>
  );
}
