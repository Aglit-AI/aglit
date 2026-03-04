import { useEffect, useMemo, useState } from 'react';

import { Loader2 } from 'lucide-react';

export interface ReferenceAgentOverrideSummary {
  agentId: string;
  systemPromptAppend: string;
  updatedAt: string;
  updatedBy?: string;
}

interface ReferenceAgentOverridesSectionProps {
  referenceId: string;
  overrides: ReferenceAgentOverrideSummary[];
  loading: boolean;
  error?: string | null;
  busy: boolean;
  availableAgentIds: string[];
  onSave: (referenceId: string, agentId: string, systemPromptAppend: string) => Promise<void>;
  onDelete: (referenceId: string, agentId: string) => Promise<void>;
}

export function ReferenceAgentOverridesSection({
  referenceId,
  overrides,
  loading,
  error,
  busy,
  availableAgentIds,
  onSave,
  onDelete,
}: ReferenceAgentOverridesSectionProps) {
  const sortedAgentIds = useMemo(() => {
    const ids = new Set<string>(['root-agent']);
    for (const entry of availableAgentIds) {
      const trimmed = entry.trim();
      if (!trimmed) {
        continue;
      }
      ids.add(trimmed);
    }
    for (const override of overrides) {
      const trimmed = override.agentId.trim();
      if (!trimmed) {
        continue;
      }
      ids.add(trimmed);
    }
    return Array.from(ids).sort((left, right) => left.localeCompare(right));
  }, [availableAgentIds, overrides]);

  const [agentIdInput, setAgentIdInput] = useState('root-agent');
  const [promptAppendInput, setPromptAppendInput] = useState('');
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);

  useEffect(() => {
    if (editingAgentId) {
      return;
    }
    if (sortedAgentIds.length > 0 && !sortedAgentIds.includes(agentIdInput)) {
      setAgentIdInput(sortedAgentIds[0]);
    }
  }, [agentIdInput, editingAgentId, sortedAgentIds]);

  const resetForm = () => {
    setEditingAgentId(null);
    setPromptAppendInput('');
    if (sortedAgentIds.includes('root-agent')) {
      setAgentIdInput('root-agent');
      return;
    }
    if (sortedAgentIds.length > 0) {
      setAgentIdInput(sortedAgentIds[0]);
    }
  };

  const handleEdit = (override: ReferenceAgentOverrideSummary) => {
    setEditingAgentId(override.agentId);
    setAgentIdInput(override.agentId);
    setPromptAppendInput(override.systemPromptAppend);
  };

  const handleSave = async () => {
    const normalizedAgentId = agentIdInput.trim();
    const normalizedPrompt = promptAppendInput.trim();
    if (!normalizedAgentId || !normalizedPrompt) {
      return;
    }
    await onSave(referenceId, normalizedAgentId, normalizedPrompt);
    resetForm();
  };

  const disableSave =
    busy || agentIdInput.trim().length === 0 || promptAppendInput.trim().length === 0;

  return (
    <section className="mt-4 rounded-xl border border-slate-700/70 bg-slate-900/60 p-4">
      <div className="text-xs font-semibold uppercase tracking-wide text-slate-300">
        Agent Overrides
      </div>
      <p className="mt-1 text-xs text-slate-400">
        Override existing agents for this aglit reference. Use this to tweak prompts for root-agent
        or other agent IDs.
      </p>

      <div className="mt-3 rounded-lg border border-slate-700/70 bg-slate-950/60 p-3">
        <div className="text-[11px] uppercase tracking-wide text-slate-400">Current Overrides</div>
        {loading ? (
          <div className="mt-2 inline-flex items-center gap-2 text-xs text-slate-300">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            Loading overrides...
          </div>
        ) : error ? (
          <div className="mt-2 text-xs text-rose-300">Failed to load overrides: {error}</div>
        ) : overrides.length === 0 ? (
          <div className="mt-2 text-xs text-slate-500">No overrides yet.</div>
        ) : (
          <div className="mt-2 space-y-2">
            {overrides.map(override => (
              <div
                key={override.agentId}
                className="rounded border border-slate-700 bg-slate-900/70 px-2 py-2 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-mono text-slate-100">{override.agentId}</div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleEdit(override)}
                      className="rounded border border-slate-600/70 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-200 hover:border-slate-500"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        void onDelete(referenceId, override.agentId);
                      }}
                      className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] text-rose-200 hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-70"
                    >
                      Remove
                    </button>
                  </div>
                </div>
                <pre className="mt-2 whitespace-pre-wrap rounded border border-slate-700 bg-slate-950 px-2 py-2 text-[11px] text-slate-200">
                  {override.systemPromptAppend}
                </pre>
                <div className="mt-1 text-[11px] text-slate-500">
                  Updated {new Date(override.updatedAt).toLocaleString()}
                  {override.updatedBy ? ` • ${override.updatedBy}` : ''}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="mt-3 rounded-lg border border-slate-700/70 bg-slate-950/60 p-3">
        <div className="text-[11px] uppercase tracking-wide text-slate-400">
          {editingAgentId ? `Edit Override (${editingAgentId})` : 'Add Override'}
        </div>

        <div className="mt-2 space-y-2">
          <label className="block text-[11px] uppercase tracking-wide text-slate-400">
            Agent ID
            <input
              value={agentIdInput}
              onChange={event => setAgentIdInput(event.target.value)}
              list={`aglit-override-agents-${referenceId}`}
              disabled={busy || Boolean(editingAgentId)}
              className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 disabled:cursor-not-allowed disabled:opacity-70"
              placeholder="root-agent"
            />
            <datalist id={`aglit-override-agents-${referenceId}`}>
              {sortedAgentIds.map(id => (
                <option key={id} value={id} />
              ))}
            </datalist>
          </label>

          <label className="block text-[11px] uppercase tracking-wide text-slate-400">
            System Prompt Append
            <textarea
              value={promptAppendInput}
              onChange={event => setPromptAppendInput(event.target.value)}
              disabled={busy}
              rows={5}
              className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-100 disabled:cursor-not-allowed disabled:opacity-70"
              placeholder="Append prompt text that should be added to this agent's system prompt."
            />
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={disableSave}
              onClick={() => {
                void handleSave();
              }}
              className="inline-flex items-center gap-2 rounded border border-sky-500/40 bg-sky-500/20 px-3 py-1 text-[11px] font-medium text-sky-100 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-70"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              Save Override
            </button>
            {editingAgentId ? (
              <button
                type="button"
                disabled={busy}
                onClick={resetForm}
                className="rounded border border-slate-600/70 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 hover:border-slate-500 disabled:cursor-not-allowed disabled:opacity-70"
              >
                Cancel
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
