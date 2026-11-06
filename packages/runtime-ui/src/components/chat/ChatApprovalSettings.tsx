import { useEffect, useState } from 'react';

import { executeTool } from '../../hooks/useToolsAPI';
import { useSessionConversationStore } from '../../stores/sessionConversationStore';
import { GlassSelectMenu } from '../shared/GlassSelectMenu';

type ApprovalMode = 'intelligent' | 'read_only' | 'all';
const options = [
  {
    value: 'intelligent' as const,
    label: 'Smart approval',
    description: 'Ask only for risky actions.',
  },
  {
    value: 'read_only' as const,
    label: 'Auto-approve read-only actions',
    description: 'Ask for every action that is not read-only.',
  },
  {
    value: 'all' as const,
    label: 'Manually approve all actions',
    description: 'Ask for every action.',
  },
];

export function ChatApprovalSettings({
  sessionId,
  deviceId,
}: {
  sessionId?: string | null;
  deviceId?: string | null;
}) {
  const conversation = useSessionConversationStore(state =>
    sessionId ? state.conversations[sessionId] : undefined
  );
  const storedMode = conversation?.sessionContext?.toolApprovalMode;
  const savedMode = options.some(option => option.value === storedMode)
    ? (storedMode as ApprovalMode)
    : null;
  const [mode, setMode] = useState<ApprovalMode>(savedMode ?? 'intelligent');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    setMode(savedMode ?? 'intelligent');
  }, [sessionId, savedMode]);
  useEffect(() => {
    setNotice('');
    setError('');
  }, [sessionId]);

  const save = async () => {
    const employeeId = conversation?.employeeId;
    if (!sessionId || !employeeId || busy) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const result = await executeTool({
        toolName: 'p1_chat',
        employeeId,
        deviceId: deviceId ?? undefined,
        args: {
          action: 'set_agent_mode',
          session_id: sessionId,
          employee_id: employeeId,
          auto_approve_tools: false,
          tool_approval_mode: mode,
        },
        x_aglit_ai_tool_reason: 'UI: Save approval method',
        x_aglit_ai_risk_score: 40,
      });
      if (!result.success) throw new Error(result.error || 'Could not save approval method.');
      const store = useSessionConversationStore.getState();
      const current = store.conversations[sessionId];
      if (current?.employeeId === employeeId) {
        store.updateConversation(sessionId, {
          ...current,
          sessionContext: {
            ...current.sessionContext,
            autoApproveTools: false,
            toolApprovalMode: mode,
          },
        });
      }
      setNotice('Approval method saved for this chat.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save approval method.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-w-0 space-y-2">
      <GlassSelectMenu
        value={mode}
        options={options}
        onChange={setMode}
        disabled={busy || !conversation?.employeeId}
        ariaLabel="Approval method"
        align="start"
        buttonClassName="w-full justify-between px-2.5 py-1.5 text-xs font-medium text-white"
      />
      <p className="text-[11px] text-slate-400">
        {options.find(option => option.value === mode)?.description}
      </p>
      <button
        type="button"
        onClick={() => void save()}
        disabled={
          busy ||
          !conversation?.employeeId ||
          (mode === savedMode && conversation.sessionContext?.autoApproveTools === false)
        }
        className="rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
      >
        {busy ? 'Saving…' : 'Save approval method'}
      </button>
      {error ? (
        <p role="alert" className="text-xs text-rose-300">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-xs text-slate-300">
          {notice}
        </p>
      ) : null}
    </div>
  );
}
