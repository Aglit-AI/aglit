import { useEffect, useState } from 'react';
import type { AgentHint } from '@aglit-ai/types';
import { ChevronDown, Lightbulb, LockKeyhole, Plus, Trash2 } from 'lucide-react';
import { useAgentSettingsAction } from './agent-settings-action';
import { customerSetupPrimaryButton } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';

const hintsPerPage = 5;

export function AgentHintsSettingsPanel({ employeeId }: { employeeId: string }) {
  const action = useAgentSettingsAction();
  const [hints, setHints] = useState<AgentHint[] | null>(null);
  const [defaults, setDefaults] = useState<AgentHint[]>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [page, setPage] = useState(0);
  const [expandedHint, setExpandedHint] = useState<string>();
  // Keep disabled custom reminders in the saved list even though the panel shows active ones.
  const activeHints = hints?.filter(hint => hint.enabled);
  const pageCount = Math.max(1, Math.ceil((activeHints?.length ?? 0) / hintsPerPage));
  const currentPage = Math.min(page, pageCount - 1);
  const goToPage = (next: number) => { setPage(next); setExpandedHint(undefined); };
  useEffect(() => {
    let current = true;
    setError(''); setHints(null); setDefaults([]); setSaved(false); setPage(0); setExpandedHint(undefined);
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
      // The device reattaches its managed defaults. They can include runtime-only
      // fields such as runtimeText that are deliberately invalid in a write.
      const managedIds = new Set(defaults.map(hint => hint.id));
      const custom = hints.filter(hint => !managedIds.has(hint.id));
      const result = await action('hints', employeeId, { hints: custom });
      setHints(result.hints); setDefaults(result.defaults); setSaved(true);
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Couldn’t save hints.'); }
    finally { setSaving(false); }
  };
  return <section className="space-y-4" aria-label="Agent hints">
    <div><h3 className="text-sm font-semibold text-neutral-950">Hints</h3>
      <p className="mt-1 text-xs leading-5 text-neutral-500">Every listed hint is active. Remove a custom hint to stop it. Managed hints are maintained by Aglit and are read-only.</p>
      <p className="mt-1 text-xs leading-5 text-neutral-500">Periodic hints appear at todo checkpoints and occasionally after tools. Message hints accompany each message you send. Changes apply at the next matching event, including in existing chats.</p></div>
    {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    {!hints && error && <button type="button" onClick={() => setLoadAttempt(value => value + 1)} className="text-xs font-semibold text-neutral-700">Try again</button>}
    {!hints && !error && <p role="status">Loading hints…</p>}
    <fieldset disabled={saving} className="space-y-3">
      {activeHints?.slice(currentPage * hintsPerPage, (currentPage + 1) * hintsPerPage).map(hint => {
        const original = defaults.find(value => value.id === hint.id);
        const expanded = expandedHint === hint.id;
        return <article key={hint.id} className="rounded-xl border border-neutral-200 bg-white">
          <button type="button" aria-expanded={expanded} aria-controls={`hint-${hint.id}`} onClick={() => setExpandedHint(expanded ? undefined : hint.id)}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-neutral-900 hover:bg-neutral-50">
            <Lightbulb className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{hint.title || 'Untitled hint'}</span>
            <ChevronDown className={`h-4 w-4 shrink-0 text-neutral-500 ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
          <div id={`hint-${hint.id}`} hidden={!expanded} className="border-t border-neutral-100 p-3">
          <div className="mb-3 flex items-center gap-2">
            <span className="flex-1 text-[11px] font-semibold text-neutral-500">{original ? 'Managed · Read-only' : 'Custom hint'}</span>
            {original ? <LockKeyhole aria-label="Managed hint" className="h-3.5 w-3.5 text-neutral-400" /> :
              <button type="button" aria-label={`Remove ${hint.title || 'hint'}`} onClick={() => { setHints(values => values?.filter(value => value.id !== hint.id) ?? null); setSaved(false); }} className="p-1 text-neutral-500"><Trash2 className="h-3.5 w-3.5" /></button>}
          </div>
          <label className="mb-3 block text-xs text-neutral-700">When<select aria-label={`Hint trigger ${hint.id}`} disabled={!!original} value={hint.trigger ?? 'periodic'} onChange={event => change(hint.id, { trigger: event.target.value as AgentHint['trigger'] })} className="mt-1 w-full rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-sm text-neutral-950 disabled:bg-neutral-50"><option value="periodic">Periodically during work</option><option value="message_send">On message send</option></select></label>
          <label className="mb-3 block text-xs text-neutral-700">Condition<select aria-label={`Hint condition ${hint.id}`} disabled={!!original} value={hint.condition ?? 'always'} onChange={event => change(hint.id, { condition: event.target.value as AgentHint['condition'] })} className="mt-1 w-full rounded-lg border border-neutral-200 bg-white px-2.5 py-2 text-sm text-neutral-950 disabled:bg-neutral-50"><option value="always">Always</option><option value="pending_todos">There are pending todos</option></select></label>
          <label className="block text-xs text-neutral-700">Title<input readOnly={!!original} aria-label={`Hint title ${hint.id}`} value={hint.title} maxLength={120} onChange={event => change(hint.id, { title: event.target.value })} className="mt-1 w-full rounded-lg border border-neutral-200 px-2.5 py-2 text-sm text-neutral-950" /></label>
          <label className="mt-3 block text-xs text-neutral-700">Reminder<textarea readOnly={!!original} aria-label={`Hint reminder ${hint.id}`} value={hint.text} maxLength={10000} rows={4} onChange={event => change(hint.id, { text: event.target.value })} className="mt-1 w-full rounded-lg border border-neutral-200 px-2.5 py-2 text-xs leading-5 text-neutral-800" /></label>
          </div>
        </article>;
      })}
      {pageCount > 1 && <nav aria-label="Hint pages" className="flex items-center justify-between gap-2 text-xs text-neutral-600">
        <button type="button" className="rounded-md border px-3 py-1.5 disabled:opacity-40" disabled={currentPage === 0} onClick={() => goToPage(currentPage - 1)}>Previous</button>
        <span role="status">Page {currentPage + 1} of {pageCount}</span>
        <button type="button" className="rounded-md border px-3 py-1.5 disabled:opacity-40" disabled={currentPage === pageCount - 1} onClick={() => goToPage(currentPage + 1)}>Next</button>
      </nav>}
      {hints && <button type="button" onClick={() => {
        const id = crypto.randomUUID();
        setHints([...hints, { id, title: 'New reminder', text: '', enabled: true, trigger: 'periodic' }]);
        setPage(Math.floor((activeHints?.length ?? 0) / hintsPerPage));
        setExpandedHint(id);
        setSaved(false);
      }} disabled={hints.length >= 50} className="flex items-center gap-1.5 text-xs font-semibold text-neutral-700"><Plus className="h-3.5 w-3.5" />Add hint</button>}
    </fieldset>
    {saved && <p role="status" className="text-xs text-neutral-600">Hints saved. These reminders apply at the next matching event.</p>}
    {hints && <button type="button" onClick={() => void save()} disabled={saving || hints.some(hint => !hint.title.trim() || !hint.text.trim())} className={customerSetupPrimaryButton}>{saving ? 'Saving…' : 'Save hints'}</button>}
  </section>;
}
