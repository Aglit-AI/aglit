import { SlidersHorizontal } from 'lucide-react';
import { useEffect, useState } from 'react';
import { PROVIDER_REASONING_EFFORTS, normalizeProviderReasoningEffort, type Provider, type ProviderModelSettings, type RuntimeApi } from '@aglit-ai/types';
import { modelProxyAction } from '../../setup/model-proxy-action';
import { useRemoteScopeStore } from '../../../stores/remoteScopeStore';
import { p1_chatTools } from '../../../generated/tool-client';

export interface ChatModelPickerProps {
  employeeId: string;
  deviceId?: string | null;
  value?: ProviderModelSettings | null;
  defaults?: ProviderModelSettings | null;
  disabled?: boolean;
  onChange: (value: ProviderModelSettings) => Promise<void>;
}

const modelKey = (provider?: string, model?: string, account?: string) =>
  model ? JSON.stringify([provider, model, account ?? '']) : '';

export async function saveChatModelSelection(employeeId: string, deviceId: string | null | undefined, sessionId: string, selection: ProviderModelSettings) {
  const result = await p1_chatTools.chat({
    action: 'set_provider_settings', employee_id: employeeId, session_id: sessionId,
    provider_settings: { chatModel: '', chatEndpointId: '', ...selection },
  }, 'Save chat model settings', { employeeId, deviceId: deviceId ?? undefined });
  if (!result.success || result.isError) throw new Error(result.error || 'Could not save chat model settings.');
}

export function ChatModelFields({ employeeId, deviceId, value, defaults, disabled, onChange }: ChatModelPickerProps) {
  const epoch = useRemoteScopeStore(state => state.cacheEpoch);
  const scope = JSON.stringify([employeeId, deviceId, epoch]);
  const [catalog, setCatalog] = useState<{ scope: string; data?: RuntimeApi.GetAgentModelCatalogOutput }>();
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let active = true;
    void modelProxyAction({ model_action: 'catalog', employee_id: employeeId }, deviceId ?? undefined)
      .then(({ catalog_result: data }) => {
        if (active) setCatalog({ scope, data: data?.success ? data : undefined });
      }, () => { if (active) setCatalog({ scope }); });
    return () => { active = false; };
  }, [employeeId, deviceId, scope, attempt]);

  const data = catalog?.scope === scope ? catalog.data : undefined;
  const options = (data?.accounts ?? []).flatMap(account => account.models.map(model => ({
    key: modelKey(model.provider, model.id, account.id),
    provider: model.provider as Provider,
    model: model.id,
    label: `${model.name || model.id} · ${account.name}`,
    accountId: account.id,
    available: account.available && data?.proxyingEnabled === true,
  }))).filter(option => option.provider && !['mock', 'aglit'].includes(option.provider));
  const key = modelKey(value?.chatProvider, value?.chatModel, value?.chatEndpointId);
  const provider = value?.chatProvider ?? defaults?.chatProvider ?? data?.settings?.provider;
  const defaultModel = defaults?.chatModel ?? data?.settings?.model;
  const save = async (next: ProviderModelSettings) => {
    setSaving(true);
    setError(undefined);
    try { await onChange(next); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save chat model settings.'); }
    finally { setSaving(false); }
  };
  const selectClass = 'block w-full min-w-0 rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm text-neutral-950 disabled:opacity-60';

  return <div className="space-y-2 text-neutral-950" aria-busy={saving}>
    <label className="block space-y-1 text-xs font-medium">Model
      <select className={selectClass} value={key} disabled={disabled || saving}
        onChange={event => {
          const selected = options.find(option => option.key === event.target.value);
          if (selected?.available) {
            void save({ chatProvider: selected.provider, chatModel: selected.model,
              chatEndpointId: selected.accountId, useModelProxy: true });
          } else if (!event.target.value) void save({});
        }}>
        <option value="">{defaultModel ? `Agent default · ${defaultModel}` : 'Agent default'}</option>
        {key && !options.some(option => option.key === key) ? <option value={key}>{value?.chatModel}</option> : null}
        {options.map(option => <option key={option.key} value={option.key} disabled={!option.available}>
          {option.label}{option.available ? '' : ' (unavailable on this device)'}
        </option>)}
      </select>
    </label>
    {provider === 'codex' ? <label className="block space-y-1 text-xs font-medium">Reasoning effort
      <select className={selectClass} value={value?.reasoningEffort ?? ''} disabled={disabled || saving}
        onChange={event => void save({ ...value, reasoningEffort: normalizeProviderReasoningEffort(event.target.value) ?? undefined })}>
        <option value="">{defaults?.reasoningEffort && !value?.chatModel ? `Default · ${defaults.reasoningEffort}` : 'Default'}</option>
        {PROVIDER_REASONING_EFFORTS.map(effort => <option key={effort} value={effort}>{effort}</option>)}
      </select>
    </label> : null}
    {catalog?.scope !== scope ? <p role="status" className="text-xs text-neutral-500">Loading account models…</p> : !data ?
      <p role="status" className="text-xs text-neutral-600">Could not load account models. <button type="button" className="underline" onClick={() => { setCatalog(undefined); setAttempt(count => count + 1); }}>Retry</button></p> :
      !options.length ? <p role="status" className="text-xs text-neutral-500">No models in the account pool.</p> : null}
    {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}
  </div>;
}

export function ChatModelPicker(props: ChatModelPickerProps) {
  const [open, setOpen] = useState(false);
  return <div className="relative min-w-0"
    onKeyDown={event => { if (open && event.key === 'Escape') { event.stopPropagation(); setOpen(false); } }}>
    <button type="button" aria-expanded={open} aria-label="Chat model and reasoning effort"
      className="flex h-9 max-w-full items-center gap-1.5 rounded-md px-2 text-xs font-medium text-current hover:bg-neutral-500/10 focus-visible:outline focus-visible:outline-2"
      onClick={() => setOpen(value => !value)}>
      <SlidersHorizontal size={14} aria-hidden="true" />
      <span className="max-w-36 truncate">{props.value?.chatModel || 'Agent default'}</span>
      {props.value?.reasoningEffort ? <span>{props.value.reasoningEffort}</span> : null}
    </button>
    {open ? <div className="absolute bottom-full left-0 z-30 mb-2 max-h-[55dvh] w-[min(20rem,calc(100vw-2rem))] overflow-auto rounded-lg border border-neutral-200 bg-white p-3 shadow-lg">
      <ChatModelFields {...props} />
    </div> : null}
  </div>;
}
