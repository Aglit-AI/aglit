import { useEffect, useRef, useState } from 'react';
import { RuntimeApiEndpoint } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';
import { customerSetupPrimaryButton } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';

export function AgentSystemPromptSettingsPanel({ agentId, systemPrompt, onSaved }: {
  agentId: string; systemPrompt?: string; onSaved(systemPrompt: string): void;
}) {
  const [draft, setDraft] = useState(systemPrompt ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => { pending.current?.abort(); }, []);
  const save = async () => {
    if (saving || systemPrompt === undefined) return;
    const controller = new AbortController(); pending.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    setSaving(true); setError(null); setSaved(false);
    try {
      await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.UPDATE_AGENT_SYSTEM_PROMPT, {
        input: { agentId, systemPrompt: draft }, transport: 'http', signal,
      });
      const { agent } = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT, {
        input: { agentId }, cache: 'no-store', signal,
      });
      if (controller.signal.aborted) return;
      if (agent?.id !== agentId || agent.systemPrompt !== draft) throw new Error('Saved system prompt could not be verified. Reopen settings to check it.');
      onSaved(draft); setSaved(true);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Couldn’t save system prompt.');
    } finally { if (!controller.signal.aborted) setSaving(false); }
  };
  return <form className="space-y-5" onSubmit={event => { event.preventDefault(); void save(); }}>
    <label className="block space-y-2 text-sm text-neutral-800">
      <span className="font-semibold">System prompt</span>
      <span className="block text-xs text-neutral-500">Core instructions for this agent’s conversations.</span>
      <textarea aria-label="System prompt" value={draft} maxLength={16000} rows={12}
        disabled={saving || systemPrompt === undefined}
        onChange={event => { setDraft(event.target.value); setSaved(false); }}
        className="block max-h-[20dvh] sm:max-h-none w-full resize-y rounded-xl border border-neutral-200 bg-white px-3 py-2 text-base leading-6 text-neutral-950" />
    </label>
    {systemPrompt === undefined && <p role="alert" className="text-sm text-red-700">System prompt unavailable. Reopen settings to retry.</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {saved && <p role="status" className="text-sm text-neutral-600">System prompt saved.</p>}
    <button type="submit" className={customerSetupPrimaryButton} disabled={saving || systemPrompt === undefined || draft === systemPrompt}>
      {saving ? 'Saving…' : 'Save system prompt'}
    </button>
  </form>;
}
