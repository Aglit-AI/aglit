import { useEffect, useRef, useState } from 'react';
import { RuntimeApiEndpoint } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';
import { customerSetupPrimaryButton } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';

export function AgentSkillNotesSettingsPanel({ agentId, text, onSaved }: {
  agentId: string; text?: string; onSaved(text: string): void;
}) {
  const [draft, setDraft] = useState(text ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => { pending.current?.abort(); }, []);
  const save = async () => {
    if (saving || text === undefined) return;
    const controller = new AbortController(); pending.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    setSaving(true); setError(null); setSaved(false);
    try {
      await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.UPDATE_AGENT_SKILLS, {
        input: { agentId, text: draft }, transport: 'http', signal,
      });
      const { skills, agentId: savedAgentId } = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_SKILL_OVERVIEW, {
        input: { agentId }, cache: 'no-store', signal,
      });
      if (controller.signal.aborted) return;
      if (savedAgentId !== agentId || skills.text !== draft) throw new Error('Saved skill instructions could not be verified. Reopen settings to check it.');
      onSaved(draft); setSaved(true);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Couldn’t save skill instructions.');
    } finally { if (!controller.signal.aborted) setSaving(false); }
  };
  return <form className="space-y-5" onSubmit={event => { event.preventDefault(); void save(); }}>
    <label className="block space-y-2 text-sm text-neutral-800">
      <span className="font-semibold">Skill instructions</span>
      <span className="block text-xs text-neutral-500">Additional skills and instructions used by this agent.</span>
      <textarea aria-label="Skill instructions" value={draft} maxLength={65536} rows={12}
        disabled={saving || text === undefined}
        onChange={event => { setDraft(event.target.value); setSaved(false); }}
        className="block w-full resize-y rounded-xl border border-neutral-200 bg-white px-3 py-2 text-base leading-6 text-neutral-950" />
    </label>
    {text === undefined && <p role="alert" className="text-sm text-red-700">Skill instructions unavailable. Reopen settings to retry.</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {saved && <p role="status" className="text-sm text-neutral-600">Skill instructions saved.</p>}
    <button type="submit" className={customerSetupPrimaryButton} disabled={saving || text === undefined || draft === text}>
      {saving ? 'Saving…' : 'Save skill instructions'}
    </button>
  </form>;
}
