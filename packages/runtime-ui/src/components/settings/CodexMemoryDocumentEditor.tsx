import { useEffect, useRef, useState } from 'react';
import { RuntimeApiEndpoint } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';
import { customerSetupPrimaryButton } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';

export function CodexMemoryDocumentEditor({ agentId, name, text, onSaved }: {
  agentId: string; name: string; text: string; onSaved(): void;
}) {
  const [draft, setDraft] = useState(text);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function save() {
    if (saving || draft === text) return;
    const controller = new AbortController(); pending.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    setSaving(true); setError('');
    try {
      await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.UPDATE_AGENT_CODEX_MEMORY, {
        input: { agentId, name, text: draft, expectedText: text }, transport: 'http', signal,
      });
      const result = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_CODEX_MEMORIES, {
        input: { agentId }, cache: 'no-store', signal,
      });
      const actual = result.documents.find(document => document.name === name);
      if (actual?.text !== draft && !(draft.trim() === '' && !actual)) throw new Error('Saved memory could not be verified. Refresh before retrying.');
      if (!controller.signal.aborted) onSaved();
    } catch (failure) { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Couldn’t save memory.'); }
    finally { if (!controller.signal.aborted) setSaving(false); }
  }
  return <form className="space-y-3" onSubmit={event => { event.preventDefault(); void save(); }}>
    <label className="block space-y-2 text-xs font-medium text-neutral-700">{name}
      <textarea aria-label={`Memory ${name}`} value={draft} maxLength={131072} rows={10} disabled={saving}
        onChange={event => setDraft(event.target.value)} className="block w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-base leading-6 text-neutral-950" />
    </label>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    <button type="submit" disabled={saving || draft === text} className={customerSetupPrimaryButton}>{saving ? 'Saving…' : 'Save memory'}</button>
  </form>;
}
