import { useAgentSettingsAction } from './agent-settings-action';
import { useEffect, useRef, useState } from 'react';
import { customerSetupPrimaryButton } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';

export function AgentSystemPromptSettingsPanel({ employeeId, systemPrompt: providedSystemPrompt, onSaved }: {
  employeeId: string; systemPrompt?: string; onSaved(systemPrompt: string): void;
}) {
  const agentSettingsAction = useAgentSettingsAction();
  // The web console's employee record is public metadata and carries no soul text.
  // Read it through the authorized settings action the save already uses.
  const [loadedSystemPrompt, setLoadedSystemPrompt] = useState<string>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const systemPrompt = providedSystemPrompt ?? loadedSystemPrompt;
  const [draft, setDraft] = useState(systemPrompt ?? '');
  useEffect(() => {
    if (providedSystemPrompt !== undefined) return;
    let cancelled = false;
    setLoadFailed(false);
    agentSettingsAction('prompt', employeeId).then(result => {
      if (cancelled) return;
      if (result.employeeId !== employeeId || typeof result.systemPrompt !== 'string') throw new Error('Soul unavailable');
      setLoadedSystemPrompt(result.systemPrompt);
      setDraft(result.systemPrompt);
    }).catch(() => { if (!cancelled) setLoadFailed(true); });
    return () => { cancelled = true; };
  }, [agentSettingsAction, employeeId, loadAttempt, providedSystemPrompt]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => { pending.current?.abort(); }, []);
  const save = async () => {
    if (saving || systemPrompt === undefined) return;
    const controller = new AbortController(); pending.current = controller;
    setSaving(true); setError(null); setSaved(false);
    try {
      await agentSettingsAction('prompt',employeeId,{system_prompt:draft});
      const actual = await agentSettingsAction('prompt',employeeId);
      if (controller.signal.aborted) return;
      if (actual.employeeId !== employeeId || actual.systemPrompt !== draft) throw new Error('Saved soul could not be verified. Reopen settings to check it.');
      setLoadedSystemPrompt(draft); onSaved(draft); setSaved(true);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Couldn’t save soul.');
    } finally { if (!controller.signal.aborted) setSaving(false); }
  };
  return <form className="space-y-5" onSubmit={event => { event.preventDefault(); void save(); }}>
    <label className="block space-y-2 text-sm text-neutral-800">
      <span className="font-semibold">Soul</span>
      <span className="block text-xs text-neutral-500">Core instructions for this agent’s conversations.</span>
      <textarea aria-label="Soul" value={draft} maxLength={16000} rows={12}
        disabled={saving || systemPrompt === undefined}
        onChange={event => { setDraft(event.target.value); setSaved(false); }}
        className="block max-h-[20dvh] sm:max-h-none w-full resize-y rounded-xl border border-neutral-200 bg-white px-3 py-2 text-base leading-6 text-neutral-950" />
    </label>
    {systemPrompt === undefined && !loadFailed && <p role="status" className="text-sm text-neutral-500">Loading soul…</p>}
    {systemPrompt === undefined && loadFailed && <p role="alert" className="text-sm text-red-700">
      Soul unavailable. <button type="button" className="underline" onClick={() => setLoadAttempt(value => value + 1)}>Try again</button>
    </p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {saved && <p role="status" className="text-sm text-neutral-600">Soul saved.</p>}
    <button type="submit" className={customerSetupPrimaryButton} disabled={saving || systemPrompt === undefined || draft === systemPrompt}>
      {saving ? 'Saving…' : 'Save soul'}
    </button>
  </form>;
}
