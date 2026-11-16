import { useEffect, useState } from 'react';
import type { AgentHint } from '@aglit-ai/types';
import { Lightbulb, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useAgentSettingsAction } from './agent-settings-action';
import { customerSetupPrimaryButton } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';

export function AgentHintsSettingsPanel({ employeeId }: { employeeId: string }) {
  const action = useAgentSettingsAction();
  const [hints, setHints] = useState<AgentHint[] | null>(null);
  const [defaults, setDefaults] = useState<AgentHint[]>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setError('');
    action('hints', employeeId).then(result => {
      if (current) { setHints(result.hints); setDefaults(result.defaults); }
    }).catch(failure => { if (current) setError(/Invalid arguments|unknown.*action|Invalid or unknown/i.test(failure.message)
      ? 'Hints aren’t available on this device yet. Update this device and try again.' : failure.message); });
    return () => { current = false; };
  }, [action, employeeId, loadAttempt]);
  const change = (id: string, patch: Partial<AgentHint>) => {
    setHints(values => values?.map(hint => hint.id === id ? { ...hint, ...patch } : hint) ?? null);
    setSaved(false);
  };
  const save = async () => {
    if (!hints || saving) return;
    setSaving(true); setError(''); setSaved(false);
    try {
      const result = await action('hints', employeeId, { hints });
      setHints(result.hints); setSaved(true);
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Couldn’t save hints.'); }
    finally { setSaving(false); }
  };
  return <section className="space-y-4" aria-label="Agent hints">
    <div><h3 className="text-sm font-semibold text-neutral-950">Hints</h3>
      <p className="mt-1 text-xs leading-5 text-neutral-500">Reminders help this agent follow instructions while it works. Enabled hints are delivered with tool results and appear as reminder cards in the chat.</p>
      <p className="mt-1 text-xs leading-5 text-neutral-500">Default hints appear at todo checkpoints and occasionally during unfinished work. Custom hints appear at checkpoints and occasionally after tools. Changes apply to the next tool result, including in existing chats.</p></div>
    {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    {!hints && error && <button type="button" onClick={() => setLoadAttempt(value => value + 1)} className="text-xs font-semibold text-neutral-700">Try again</button>}
    {!hints && !error && <p role="status">Loading hints…</p>}
    <fieldset disabled={saving} className="space-y-3">
      {hints?.map(hint => {
        const original = defaults.find(value => value.id === hint.id);
        return <article key={hint.id} className="rounded-xl border border-neutral-200 bg-white p-3 shadow-sm">
          <div className="mb-3 flex items-center gap-2">
            <Lightbulb className="h-4 w-4 shrink-0 text-amber-600" />
            <span className="flex-1 text-[11px] font-semibold text-neutral-500">{original ? 'Default hint' : 'Custom hint'}</span>
            <label className="flex items-center gap-1.5 text-xs text-neutral-700"><input type="checkbox" checked={hint.enabled} onChange={event => change(hint.id, { enabled: event.target.checked })} />Enabled</label>
            {original ? <button type="button" aria-label={`Reset ${hint.title}`} onClick={() => change(hint.id, original)} className="p-1 text-neutral-500"><RotateCcw className="h-3.5 w-3.5" /></button> :
              <button type="button" aria-label={`Remove ${hint.title || 'hint'}`} onClick={() => { setHints(values => values?.filter(value => value.id !== hint.id) ?? null); setSaved(false); }} className="p-1 text-neutral-500"><Trash2 className="h-3.5 w-3.5" /></button>}
          </div>
          <label className="block text-xs text-neutral-700">Title<input aria-label={`Hint title ${hint.id}`} value={hint.title} maxLength={120} onChange={event => change(hint.id, { title: event.target.value })} className="mt-1 w-full rounded-lg border border-neutral-200 px-2.5 py-2 text-sm text-neutral-950" /></label>
          <label className="mt-3 block text-xs text-neutral-700">Reminder<textarea aria-label={`Hint reminder ${hint.id}`} value={hint.text} maxLength={10000} rows={4} onChange={event => change(hint.id, { text: event.target.value })} className="mt-1 w-full rounded-lg border border-neutral-200 px-2.5 py-2 text-xs leading-5 text-neutral-800" /></label>
        </article>;
      })}
      {hints && <button type="button" onClick={() => { setHints(values => [...(values ?? []), { id: crypto.randomUUID(), title: 'New reminder', text: '', enabled: true }]); setSaved(false); }} disabled={hints.length >= 50} className="flex items-center gap-1.5 text-xs font-semibold text-neutral-700"><Plus className="h-3.5 w-3.5" />Add hint</button>}
    </fieldset>
    {saved && <p role="status" className="text-xs text-neutral-600">Hints saved. The next tool result uses these reminders.</p>}
    {hints && <button type="button" onClick={() => void save()} disabled={saving || hints.some(hint => !hint.title.trim() || !hint.text.trim())} className={customerSetupPrimaryButton}>{saving ? 'Saving…' : 'Save hints'}</button>}
  </section>;
}
