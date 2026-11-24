import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Bot, Check, Loader2, Server } from 'lucide-react';
import type { RuntimeApi } from '@aglit-ai/types';
import { modelProxyAction } from '../setup/model-proxy-action';
import { customerProviderImages } from '../../../../host-setup-shared/src/ui/customerProviderImages';
import { useAgentSettingsDeviceId } from './agent-settings-action';

type Catalog = RuntimeApi.GetAgentModelCatalogOutput;
type Account = NonNullable<Catalog['accounts']>[number];
type SignInProvider = 'codex' | 'claude' | 'grok';

/** Providers whose accounts the chat model picker can use and whose sign-in the desktop can open. */
const PROVIDERS: { id: SignInProvider; label: string; detail: string }[] = [
  { id: 'codex', label: 'ChatGPT', detail: 'Codex models with your ChatGPT plan' },
  { id: 'claude', label: 'Claude', detail: 'Claude models with your Claude plan' },
  { id: 'grok', label: 'Grok', detail: 'Grok models with your xAI account' },
];
const READ_TIMEOUT_MS = 25_000;
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const SIGN_IN_POLL_MS = 3_000;

const secondary = 'text-[var(--aglit-color-secondary)]';
const line = 'border-[var(--aglit-line-soft)]';
const rowButton = `min-h-9 shrink-0 rounded-lg border ${line} px-3 text-sm font-medium transition-colors hover:bg-[var(--aglit-color-raised)] focus-visible:outline focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-40`;

function withTimeout<T>(promise: Promise<T>, message: string) {
  return Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(message)), READ_TIMEOUT_MS))]);
}

const localAccounts = (catalog: Catalog | undefined) => (catalog?.accounts ?? []).filter(account => account.kind === 'local');

// Shared pools are not this computer's own sign-ins.
const isPool = (account: Account) => (account.source_connection_id ?? account.id) === 'local:aglit-account-pool' ||
  (account.source_connection_id ?? account.id).startsWith('local:team-pool:');
const providerAccounts = (catalog: Catalog | undefined, provider: SignInProvider) => localAccounts(catalog)
  .filter(account => !account.id.startsWith('local:custom:') && !isPool(account) && account.models.some(model => model.provider === provider));
const modelCount = (accounts: Account[], provider?: SignInProvider) =>
  new Set(accounts.filter(account => account.available).flatMap(account => account.models
    .filter(model => !provider || model.provider === provider).map(model => model.id))).size;
const identities = (catalog: Catalog, provider: SignInProvider) => new Set(providerAccounts(catalog, provider)
  .filter(account => account.available).map(account => JSON.stringify([account.id, account.account_key ?? ''])));

function ProviderLogo({ provider }: { provider: string }) {
  const image = customerProviderImages[provider as keyof typeof customerProviderImages];
  return <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${line} bg-white`}>
    {image ? <img src={image} alt="" className="h-6 w-6 object-contain" /> : <Bot aria-hidden="true" className="h-5 w-5 text-neutral-700" />}
  </span>;
}

/**
 * Adds provider accounts and local model servers on a desktop computer, local or remote.
 * Sign-in opens in that computer's browser through its own model tool; credentials never
 * pass through this page. The dialog only reads the target computer's own accounts.
 */
export function DeviceProviderAccounts({ employeeId, remote, onChanged }: { employeeId: string; remote: boolean; onChanged?(): void }) {
  const deviceId = useAgentSettingsDeviceId();
  return <DeviceProviderAccountsForTarget key={JSON.stringify([employeeId, deviceId])}
    employeeId={employeeId} deviceId={deviceId} remote={remote} onChanged={onChanged} />;
}

function DeviceProviderAccountsForTarget({ employeeId, deviceId, remote, onChanged }: {
  employeeId: string; deviceId?: string; remote: boolean; onChanged?(): void;
}) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<{ provider: SignInProvider; phase: 'starting' | 'waiting' } | null>(null);
  const [rowMessage, setRowMessage] = useState<{ provider: string; text: string; error?: boolean } | null>(null);
  const [serverUrl, setServerUrl] = useState('http://localhost:11434');
  const [serverBusy, setServerBusy] = useState(false);
  const [serverMessage, setServerMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const generation = useRef(0);
  const serverGeneration = useRef(0);
  useLayoutEffect(() => () => {
    generation.current += 1;
    serverGeneration.current += 1;
  }, []);
  const where = remote ? 'that computer' : 'this computer';

  const read = useCallback(async () => {
    const { catalog_result: value } = await withTimeout(modelProxyAction({ model_action: 'catalog', employee_id: employeeId, local_only: true }, deviceId),
      `Couldn’t reach ${where}. Check that it’s online and running Aglit.`);
    if (!value?.success) throw new Error(`Couldn’t read accounts on ${where}.`);
    return value;
  }, [employeeId, deviceId, where]);

  const load = useCallback(async () => {
    const current = generation.current;
    setLoading(true); setLoadError('');
    try { const value = await read(); if (generation.current === current) setCatalog(value); }
    catch (failure) { if (generation.current === current) setLoadError(failure instanceof Error ? failure.message : `Couldn’t reach ${where}.`); }
    finally { if (generation.current === current) setLoading(false); }
  }, [read, where]);

  useEffect(() => { void load(); return () => { generation.current += 1; }; }, [load]);

  const signIn = async (provider: SignInProvider, label: string) => {
    if (pending) return;
    const current = ++generation.current;
    setPending({ provider, phase: 'starting' }); setRowMessage(null);
    try {
      const before = identities(await read(), provider);
      if (generation.current !== current) return;
      await withTimeout(modelProxyAction({ model_action: 'provider_login', provider, mode: 'login' } as Parameters<typeof modelProxyAction>[0], deviceId, employeeId),
        `Couldn’t open ${label} sign-in on ${where}.`);
      if (generation.current !== current) return;
      setPending({ provider, phase: 'waiting' });
      const deadline = Date.now() + SIGN_IN_TIMEOUT_MS;
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, SIGN_IN_POLL_MS));
        if (generation.current !== current) return;
        const value = await read().catch(() => null);
        if (generation.current !== current) return;
        if (value) setCatalog(value);
        if (value && [...identities(value, provider)].some(identity => !before.has(identity))) {
          setRowMessage({ provider, text: `${label} account added. Its models are now in the model picker.` });
          onChanged?.();
          return;
        }
      }
      setRowMessage({ provider, text: `No new ${label} account showed up on ${where}. Finish signing in there and try again. Signing in to an account that’s already added doesn’t add another.`, error: true });
    } catch (failure) {
      if (generation.current === current) setRowMessage({ provider, text: failure instanceof Error ? failure.message : `Couldn’t open ${label} sign-in.`, error: true });
    } finally {
      if (generation.current === current) setPending(null);
    }
  };

  const cancel = () => { generation.current += 1; setPending(null); setRowMessage(null); };

  const addServer = async () => {
    if (serverBusy || !serverUrl.trim()) return;
    const current = serverGeneration.current;
    setServerBusy(true); setServerMessage(null);
    try {
      const found = await withTimeout(modelProxyAction({ model_action: 'discover', endpoint_url: serverUrl.trim() }, deviceId, employeeId),
        `Couldn’t reach that server from ${where}.`);
      if (serverGeneration.current !== current) return;
      const first = found.models?.[0]?.id;
      if (!first) throw new Error('That server didn’t list any models.');
      await withTimeout(modelProxyAction({ model_action: 'save', endpoint_url: serverUrl.trim(), model_id: first } as Parameters<typeof modelProxyAction>[0], deviceId, employeeId),
        `Couldn’t save that server on ${where}.`);
      if (serverGeneration.current !== current) return;
      setServerMessage({ text: `Added ${found.name || 'the server'} with ${found.models.length} model${found.models.length === 1 ? '' : 's'}.` });
      onChanged?.();
      void load();
    } catch (failure) {
      if (serverGeneration.current === current) setServerMessage({ text: failure instanceof Error ? failure.message : 'Couldn’t add that server.', error: true });
    } finally { if (serverGeneration.current === current) setServerBusy(false); }
  };

  const customServers = localAccounts(catalog).filter(account => account.id.startsWith('local:custom:'));

  return <div className="space-y-5">
    <p className={`text-sm ${secondary}`}>
      {remote
        ? 'Sign-in opens in that computer’s browser. Finish it there, and the account shows up here and in the model picker.'
        : 'Sign-in opens in your browser. When you finish, the account shows up here and in the model picker.'}
    </p>

    <ul className={`divide-y ${line} overflow-hidden rounded-xl border ${line}`} aria-busy={loading}>
      {PROVIDERS.map(({ id, label, detail }) => {
        const accounts = providerAccounts(catalog, id);
        const count = modelCount(accounts, id);
        const signedIn = count > 0;
        const isPending = pending?.provider === id;
        const message = rowMessage?.provider === id ? rowMessage : null;
        return <li key={id} className="px-4 py-3">
          <div className="flex items-center gap-3">
            <ProviderLogo provider={id} />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{label}</div>
              <div className={`truncate text-xs ${secondary}`}>
                {loading && !catalog ? 'Checking…' : signedIn
                  ? <span className="inline-flex items-center gap-1"><Check size={12} aria-hidden="true" className="text-emerald-500" />
                    Signed in · {count} model{count === 1 ? '' : 's'}{accounts.length > 1 ? ` · ${accounts.length} accounts` : ''}</span>
                  : detail}
              </div>
            </div>
            {isPending
              ? <button type="button" className={rowButton} onClick={cancel}>Cancel</button>
              : <button type="button" className={rowButton} disabled={Boolean(pending) || (loading && !catalog) || Boolean(loadError && !catalog)}
                  onClick={() => void signIn(id, label)}>{signedIn ? 'Add account' : 'Sign in'}</button>}
          </div>
          {isPending && <p role="status" className={`mt-2 flex items-center gap-2 pl-[3.25rem] text-xs ${secondary}`}>
            <Loader2 size={12} aria-hidden="true" className="animate-spin" />
            {pending.phase === 'starting' ? `Opening ${label} sign-in on ${where}…` : `Finish signing in to ${label} in ${where}’s browser. This updates on its own.`}
          </p>}
          {message && <p role={message.error ? 'alert' : 'status'} className={`mt-2 pl-[3.25rem] text-xs ${message.error ? 'text-red-500' : 'text-emerald-600'}`}>{message.text}</p>}
        </li>;
      })}
    </ul>

    {loadError && <p role="alert" className="text-sm text-red-500">{loadError}{' '}
      <button type="button" className="underline underline-offset-2" onClick={() => void load()}>Try again</button></p>}

    <details className={`group rounded-xl border ${line} px-4 py-3`}>
      <summary className="flex cursor-pointer list-none items-center gap-3 text-sm font-medium">
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${line}`}><Server size={18} aria-hidden="true" /></span>
        <span className="min-w-0 flex-1">Local model server
          <span className={`block text-xs font-normal ${secondary}`}>{customServers.length
            ? `${customServers.length} added · ${modelCount(customServers)} models`
            : `Ollama, LM Studio or any OpenAI-compatible server on ${where}`}</span></span>
      </summary>
      <div className="mt-3 space-y-2 pl-[3.25rem]">
        <label className="block text-xs font-medium">Server address on {where}
          <input value={serverUrl} onChange={event => { setServerUrl(event.target.value); setServerMessage(null); }} spellCheck={false}
            className={`mt-1 block w-full rounded-lg border ${line} bg-transparent px-3 py-2 text-sm`} placeholder="http://localhost:11434" />
        </label>
        <button type="button" className={rowButton} disabled={serverBusy || !serverUrl.trim()} onClick={() => void addServer()}>
          {serverBusy ? 'Adding…' : 'Add server'}</button>
        {serverMessage && <p role={serverMessage.error ? 'alert' : 'status'} className={`text-xs ${serverMessage.error ? 'text-red-500' : 'text-emerald-600'}`}>{serverMessage.text}</p>}
      </div>
    </details>
  </div>;
}
