import { useAgentSettingsAction } from './agent-settings-action';
import { useEffect, useRef, useState } from 'react';
import { customerSetupPrimaryButton } from '../../../../host-setup-shared/src/ui/CustomerSetupFields';

type ApprovalSettings = { enableAutopilotByDefault: boolean; riskInstructions: string };

export function AgentApprovalSettingsPanel({ employeeId, settings, onSaved }: {
  employeeId: string;
  settings: ApprovalSettings;
  onSaved: (settings: ApprovalSettings) => void;
}) {
  const agentSettingsAction = useAgentSettingsAction();
  const [draft, setDraft] = useState(settings);
  const [loaded, setLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => () => { const pending = lifetime.current; lifetime.current = null; pending?.abort(); }, []);

  // Remote list metadata omits private risk instructions and approval preferences.
  // Fetch the authoritative section before showing or submitting editable values.
  useEffect(() => {
    let current = true;
    setLoaded(false);
    setError(null);
    void agentSettingsAction('approvals', employeeId).then(result => {
      if (!current) return;
      if (!result.success || typeof result.settings?.enableAutopilotByDefault !== 'boolean' ||
          typeof result.settings?.riskInstructions !== 'string') throw Error('Approval settings unavailable.');
      setDraft(result.settings);
      setLoaded(true);
    }).catch(failure => {
      if (current) setError(failure instanceof Error ? failure.message : 'Couldn’t read approval settings.');
    });
    return () => { current = false; };
  }, [agentSettingsAction, employeeId, attempt]);

  if (!loaded) return error ? <p role="alert" className="text-sm text-red-700">{error}{' '}
    <button type="button" className="underline" onClick={() => setAttempt(value => value + 1)}>Retry</button>
  </p> : <p role="status" className="text-sm">Loading approval settings…</p>;

  const save = async () => {
    if (saving) return;
    const controller = new AbortController();
    lifetime.current = controller;
    const timeout = setTimeout(() => controller.abort(), 12000);
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const result = await agentSettingsAction('approvals',employeeId,{enable_autopilot_by_default:draft.enableAutopilotByDefault,risk_instructions:draft.riskInstructions});
      if (controller.signal.aborted) return;
      if (!result.success) throw new Error('Couldn’t save approval settings.');
      onSaved(result.settings);
      setSaved(true);
    } catch (failure) {
      if (lifetime.current === controller) setError(controller.signal.aborted ? 'Saving timed out. Reopen settings to check the saved value.' : failure instanceof Error ? failure.message : 'Couldn’t save approval settings.');
    } finally {
      clearTimeout(timeout);
      if (lifetime.current === controller) setSaving(false);
    }
  };

  return <div className="space-y-5">
    <fieldset disabled={saving} className="space-y-3">
      <legend className="text-sm font-semibold text-neutral-950">Default approval mode</legend>
      <p className="text-xs text-neutral-500">Applied when a new conversation starts with this agent.</p>
      <label className="flex items-center gap-2 text-sm text-neutral-800">
        <input type="radio" name="agent-approval-mode" checked={!draft.enableAutopilotByDefault}
          onChange={() => { setDraft(value => ({ ...value, enableAutopilotByDefault: false })); setSaved(false); }} />
        Approve for User
      </label>
      <label className="flex items-center gap-2 text-sm text-neutral-800">
        <input type="radio" name="agent-approval-mode" checked={draft.enableAutopilotByDefault}
          onChange={() => { setDraft(value => ({ ...value, enableAutopilotByDefault: true })); setSaved(false); }} />
        Autopilot
      </label>
      <p className="text-xs text-neutral-500">Autopilot runs tools without individual approval prompts. Required runtime and operating system permissions still apply.</p>
      <label className="block space-y-2 text-sm text-neutral-800">
        <span className="font-semibold">Risk instructions</span>
        <textarea value={draft.riskInstructions} maxLength={20000} rows={5}
          className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-950"
          placeholder="Additional guidance for evaluating tool actions"
          onChange={event => { setDraft(value => ({ ...value, riskInstructions: event.target.value })); setSaved(false); }} />
      </label>
    </fieldset>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {saved && <p role="status" className="text-sm text-neutral-600">Approval settings saved for new chats.</p>}
    <button type="button" className={customerSetupPrimaryButton} disabled={saving} onClick={() => void save()}>
      {saving ? 'Saving…' : 'Save approval settings'}
    </button>
  </div>;
}
