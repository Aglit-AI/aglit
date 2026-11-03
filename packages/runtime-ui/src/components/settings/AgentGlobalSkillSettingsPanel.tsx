import { useEffect, useRef, useState } from 'react';
import { RuntimeApiEndpoint, type RuntimeApi } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';
import { customerSetupPrimaryButton } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';

type Skill = RuntimeApi.GetAgentSkillOverviewOutput['skills']['globalSkills'][number];
const field = 'block w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-base text-neutral-950';
export function AgentGlobalSkillSettingsPanel({ agentId, skill, onSaved }: {
  agentId: string; skill: Skill; onSaved(skill: Skill): void;
}) {
  const [draft, setDraft] = useState(() => ({ name: skill.name, description: skill.description ?? '', content: skill.content ?? '',
    actions: (skill.actions ?? []).map(action => ({ id: action.id, name: action.name, description: action.description ?? '', content: action.content ?? '', tags: action.tags ?? [] })) }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function save() {
    if (saving || !draft.name.trim()) return;
    const controller = new AbortController(); pending.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    setSaving(true); setError(''); setSaved(false);
    try {
      await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.UPDATE_AGENT_SKILL, {
        input: { agentId, skillId: skill.id, ...draft }, transport: 'http', signal,
      });
      const result = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_AGENT_SKILL_OVERVIEW, {
        input: { agentId }, cache: 'no-store', signal,
      });
      const actual = result.skills.globalSkills.find(value => value.id === skill.id);
      if (!actual || actual.content !== draft.content || actual.name !== draft.name.trim() || actual.description !== draft.description.trim() || JSON.stringify((actual.actions ?? []).map(action => ({ id: action.id, name: action.name, description: action.description ?? '', content: action.content ?? '', tags: action.tags ?? [] }))) !== JSON.stringify(draft.actions.map(action => ({ ...action, name: action.name.trim(), description: action.description.trim() })))) throw new Error('Saved skill could not be verified. Reopen settings to check it.');
      if (!controller.signal.aborted) { onSaved(actual); setSaved(true); }
    } catch (failure) { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Couldn’t save skill.'); }
    finally { if (!controller.signal.aborted) setSaving(false); }
  }
  const changed = () => setSaved(false);
  return <form className="mt-3 space-y-3" onSubmit={event => { event.preventDefault(); void save(); }}>
    <label className="block space-y-1 text-xs font-medium">Name<input aria-label="Skill name" value={draft.name} maxLength={120} required disabled={saving} className={field}
      onChange={event => { setDraft(value => ({ ...value, name: event.target.value })); changed(); }} /></label>
    <label className="block space-y-1 text-xs font-medium">Description<textarea aria-label="Skill description" value={draft.description} maxLength={400} rows={2} disabled={saving} className={field}
      onChange={event => { setDraft(value => ({ ...value, description: event.target.value })); changed(); }} /></label>
    <label className="block space-y-1 text-xs font-medium">Instructions<textarea aria-label="Skill instructions" value={draft.content} maxLength={65536} rows={8} disabled={saving} className={field}
      onChange={event => { setDraft(value => ({ ...value, content: event.target.value })); changed(); }} /></label>
    {draft.actions.map((action, index) => <fieldset key={action.id} disabled={saving} className="space-y-2 rounded-xl border border-neutral-200 p-3">
      <legend className="px-1 text-xs font-medium">Action {index + 1}</legend>
      {(['name', 'description', 'content'] as const).map(key => <label key={key} className="block space-y-1 text-xs capitalize">{key === 'content' ? 'Instructions' : key}
        <textarea aria-label={`Action ${index + 1} ${key}`} value={action[key]} rows={key === 'content' ? 5 : 2} maxLength={key === 'content' ? 32768 : key === 'name' ? 120 : 400} className={field}
          onChange={event => { setDraft(value => ({ ...value, actions: value.actions.map((item, position) => position === index ? { ...item, [key]: event.target.value } : item) })); changed(); }} />
      </label>)}
    </fieldset>)}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {saved && <p role="status" className="text-sm text-neutral-600">Skill saved.</p>}
    <button type="submit" disabled={saving || !draft.name.trim()} className={customerSetupPrimaryButton}>{saving ? 'Saving…' : 'Save skill'}</button>
  </form>;
}
