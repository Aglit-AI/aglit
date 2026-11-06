import { useAgentSettingsAction, useAgentSettingsDeviceId } from './agent-settings-action';
import { useEffect, useRef, useState } from 'react';
import { isPrivateNativeRuntimeView } from '../../api/private-native-runtime';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { useAgentStore } from '../../stores/agentStore';
import { customerSetupPrimaryButton } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';

export function AgentNameSettingsPanel({ employeeId, name, onSaved }: {
  employeeId: string; name: string; onSaved(name: string): void;
}) {
  const agentSettingsAction = useAgentSettingsAction();
  const targetDeviceId = useAgentSettingsDeviceId();
  const [draft, setDraft] = useState(name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => { pending.current?.abort(); pending.current = null; }, []);
  const save = async () => {
    if (saving || !draft.trim()) return;
    const controller = new AbortController(); pending.current = controller;
    setSaving(true); setError(null); setSaved(false);
    try {
      const result = await agentSettingsAction('name',employeeId,{name:draft.trim()});
      if (controller.signal.aborted) return;
      onSaved(result.name);
      if (!targetDeviceId && (isPrivateNativeRuntimeView() || !getRemoteRuntime().enabled)) useAgentStore.getState().renameAgent(employeeId, result.name);
      setDraft(result.name); setSaved(true);
    } catch (failure) {
      if (controller.signal.aborted) return;
      setError(failure instanceof Error ? failure.message : 'Couldn’t save agent name.');
    } finally { if (!controller.signal.aborted) setSaving(false); }
  };
  return <form className="space-y-5" onSubmit={event => { event.preventDefault(); void save(); }}>
    <label className="block space-y-2 text-sm text-neutral-800">
      <span className="font-semibold">Agent name</span>
      <input aria-label="Agent name" value={draft} maxLength={100} required disabled={saving}
        onChange={event => { setDraft(event.target.value); setSaved(false); }}
        className="block w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-base text-neutral-950" />
    </label>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {saved && <p role="status" className="text-sm text-neutral-600">Agent name saved.</p>}
    <button type="submit" className={customerSetupPrimaryButton} disabled={saving || !draft.trim() || draft.trim() === name}>
      {saving ? 'Saving…' : 'Save name'}
    </button>
  </form>;
}
