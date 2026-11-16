import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { executeTool } from '../../../hooks/useToolsAPI';
import { SessionDetailsTab } from './SessionDetailsTab';

type ConversationType = 'chat' | 'task' | 'project';

export function SessionTypeTab({
  sessionId, taskId, employeeId, deviceId, kind, loading, onSaved,
}: {
  sessionId?: string | null;
  taskId?: string;
  employeeId?: string | null;
  deviceId?: string | null;
  kind: ConversationType;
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
        x_aglit_ai_risk_score: 35,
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
    <div className="space-y-4">
      <div className="rounded-lg border border-neutral-200 bg-white p-3">
        <label htmlFor="conversation-type" className="mb-2 block text-xs font-semibold">Type</label>
        <select
          id="conversation-type"
          value={kind}
          disabled={loading || saving || !sessionId || !employeeId}
          onChange={event => void changeType(event.target.value as ConversationType)}
          className="min-h-10 w-full rounded-lg border border-neutral-300 bg-white px-3 text-sm text-neutral-950 disabled:opacity-60"
        >
          <option value="chat">Chat</option>
          <option value="task">Task</option>
          <option value="project">Project</option>
        </select>
        <p className="mt-2 text-xs leading-5 text-neutral-500">
          {kind === 'project' ? 'Group related work and view it in the Tasks tab.' :
            kind === 'task' ? 'Track this work on the Tasks board and optionally link it to a project.' :
              'Keep this as a conversation, or turn it into tracked work.'}
        </p>
        {saving ? <p role="status" className="mt-2 text-xs text-neutral-500">Saving…</p> :
          saved ? <p role="status" className="mt-2 text-xs text-neutral-600">Saved</p> : null}
        {error ? <p role="alert" className="mt-2 text-xs text-red-700">{error}</p> : null}
      </div>
      {kind !== 'chat' && sessionId ? (
        <SessionDetailsTab taskId={taskId} displaySessionId={sessionId} employeeId={employeeId} deviceId={deviceId} />
      ) : null}
    </div>
  );
}
