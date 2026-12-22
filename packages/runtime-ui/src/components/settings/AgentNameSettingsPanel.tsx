import { normalizeVoiceGender } from '@aglit-ai/types';
import { useAgentSettingsAction, useAgentSettingsDeviceId } from './agent-settings-action';
import { useEffect, useRef, useState } from 'react';
import { isPrivateNativeRuntimeView } from '../../api/private-native-runtime';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { useAgentStore } from '../../stores/agentStore';
import { customerSetupPrimaryButton } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';

export function AgentNameSettingsPanel({ employeeId, name, voiceGender, onSaved }: {
  employeeId: string; name: string; voiceGender?: 'female' | 'male';
  onSaved(name: string, voiceGender?: 'female' | 'male'): void;
}) {
  const agentSettingsAction = useAgentSettingsAction();
  const targetDeviceId = useAgentSettingsDeviceId();
  const [draft, setDraft] = useState(name);
  // The phone and web console's employee record is public metadata and carries no voice.
  // Read it through the settings action, and never show or save a guess in its place.
  const providedGender = normalizeVoiceGender(voiceGender);
  const [loadedGender, setLoadedGender] = useState<'female' | 'male'>();
  const [chosenGender, setChosenGender] = useState<'female' | 'male'>();
  const [voiceLoadFailed, setVoiceLoadFailed] = useState(false);
  const [voiceLoadAttempt, setVoiceLoadAttempt] = useState(0);
  const savedGender = providedGender ?? loadedGender;
  const gender = chosenGender ?? savedGender;
  useEffect(() => {
    if (providedGender !== undefined) return;
    let cancelled = false;
    setVoiceLoadFailed(false);
    agentSettingsAction('name', employeeId).then(result => {
      if (!cancelled) setLoadedGender(normalizeVoiceGender(result.voiceGender) ?? 'female');
    }).catch(failure => {
      if (cancelled) return;
      console.warn('[EmployeeSettings] could not load voice', { employeeId, deviceId: targetDeviceId, reason: failure instanceof Error ? failure.message : String(failure) });
      setVoiceLoadFailed(true);
    });
    return () => { cancelled = true; };
  }, [agentSettingsAction, employeeId, providedGender, targetDeviceId, voiceLoadAttempt]);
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
      const result = await agentSettingsAction('name',employeeId,{name:draft.trim(),...(gender ? {voice_gender:gender} : {})});
      if (controller.signal.aborted) return;
      if (gender && result.voiceGender !== gender) throw new Error('Saved voice gender could not be verified.');
      onSaved(result.name,result.voiceGender);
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
    <fieldset className="space-y-2" disabled={saving}>
      <legend className="text-sm font-semibold text-neutral-800">Voice</legend>
      <div className="flex gap-4">
        {(['female', 'male'] as const).map(value => <label key={value} className="flex items-center gap-2 text-sm">
          <input type="radio" name="voice-gender" value={value} checked={gender === value}
            onChange={() => { setChosenGender(value); setSaved(false); }} />
          {value === 'female' ? 'Female' : 'Male'}
        </label>)}
      </div>
      {savedGender === undefined && !voiceLoadFailed && <p role="status" className="text-sm text-neutral-500">Loading voice…</p>}
      {savedGender === undefined && voiceLoadFailed && <p role="alert" className="text-sm text-red-700">
        Voice unavailable. <button type="button" className="underline" onClick={() => setVoiceLoadAttempt(value => value + 1)}>Try again</button>
      </p>}
    </fieldset>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {saved && <p role="status" className="text-sm text-neutral-600">Name and voice saved.</p>}
    <button type="submit" className={customerSetupPrimaryButton} disabled={saving || !draft.trim() || draft.trim() === name && gender === savedGender}>
      {saving ? 'Saving…' : 'Save'}
    </button>
  </form>;
}
