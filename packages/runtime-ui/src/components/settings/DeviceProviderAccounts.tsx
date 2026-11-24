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
  const [serverUrl, setServerUrl] = useState('');
  const [serverBusy, setServerBusy] = useState<string | null>(null);
  type LocalServer = { url: string; name: string; added: boolean; models: { id: string }[] };
  // undefined: scanning; null: this computer can't scan (older app) or the scan failed.
  const [detected, setDetected] = useState<LocalServer[] | null | undefined>(undefined);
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

  const scan = useCallback(async () => {
    const current = serverGeneration.current;
    setDetected(undefined);
    try {
      const { local_servers } = await withTimeout(modelProxyAction({ model_action: 'discover_local' } as Parameters<typeof modelProxyAction>[0], deviceId, employeeId),
        `Couldn’t scan ${where} for local model servers.`);
      if (serverGeneration.current === current) setDetected(Array.isArray(local_servers) ? local_servers : null);
    } catch { if (serverGeneration.current === current) setDetected(null); }
  }, [deviceId, employeeId, where]);

  // Accounts and local servers load in parallel; neither waits on the other.
  useEffect(() => { void load(); void scan(); return () => { generation.current += 1; }; }, [load, scan]);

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
      const text = failure instanceof Error ? failure.message : '';
      if (generation.current === current) setRowMessage({ provider, error: true, text: /model_action must be one of/.test(text)
        ? `Signing in from here needs the latest Aglit on ${where}. Update Aglit there, then try again.`
        : text || `Couldn’t open ${label} sign-in.` });
    } finally {
      if (generation.current === current) setPending(null);
    }
  };

  const cancel = () => { generation.current += 1; setPending(null); setRowMessage(null); };

  /** Adds a loopback server on the target computer; `known` skips rediscovery for a detected server. */
  const addServer = async (url: string, known?: LocalServer) => {
    if (serverBusy || !url.trim()) return;
    const current = serverGeneration.current;
    setServerBusy(url); setServerMessage(null);
    try {
      const found = known ?? await withTimeout(modelProxyAction({ model_action: 'discover', endpoint_url: url.trim() }, deviceId, employeeId),
        `Couldn’t reach that server from ${where}.`);
      if (serverGeneration.current !== current) return;
      const first = found.models?.[0]?.id;
      if (!first) throw new Error('That server didn’t list any models.');
      await withTimeout(modelProxyAction({ model_action: 'save', endpoint_url: url.trim(), model_id: first,
        ...(known ? { name: known.name } : {}) } as Parameters<typeof modelProxyAction>[0], deviceId, employeeId),
        `Couldn’t save that server on ${where}.`);
      if (serverGeneration.current !== current) return;
      const count = found.models.length;
      setServerMessage({ text: `Added ${found.name || 'the server'} with ${count} model${count === 1 ? '' : 's'}. They’re now in the model picker.` });
      if (known) setDetected(list => list?.map(server => server.url === known.url ? { ...server, added: true } : server));
      else setServerUrl('');
      onChanged?.();
      void load();
    } catch (failure) {
      if (serverGeneration.current === current) setServerMessage({ text: failure instanceof Error ? failure.message : 'Couldn’t add that server.', error: true });
    } finally { if (serverGeneration.current === current) setServerBusy(null); }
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

    <section aria-label="Local models" className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-medium">Local models on {where}</h3>
        <button type="button" className={`text-xs underline underline-offset-2 ${secondary} disabled:opacity-40`} disabled={detected === undefined || Boolean(serverBusy)}
          onClick={() => void scan()}>{detected === undefined ? 'Scanning…' : 'Scan again'}</button>
      </div>
      <ul className={`divide-y ${line} overflow-hidden rounded-xl border ${line}`} aria-busy={detected === undefined}>
        {detected === undefined && <li className={`flex items-center gap-3 px-4 py-3 text-xs ${secondary}`}>
          <Loader2 size={14} aria-hidden="true" className="animate-spin" /> Looking for Ollama, LM Studio and other local servers…</li>}
        {detected?.map(server => {
          const port = server.url.split(':').pop();
          return <li key={server.url} className="flex items-center gap-3 px-4 py-3">
            <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${line}`}><Server size={18} aria-hidden="true" /></span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{server.name}</div>
              <div className={`truncate text-xs ${secondary}`}>{server.models.length} model{server.models.length === 1 ? '' : 's'} · port {port}</div>
            </div>
            {server.added
              ? <span className="inline-flex items-center gap-1 text-xs text-emerald-600"><Check size={12} aria-hidden="true" /> Added</span>
              : <button type="button" className={rowButton} disabled={Boolean(serverBusy)} onClick={() => void addServer(server.url, server)}>
                  {serverBusy === server.url ? 'Adding…' : 'Add'}</button>}
          </li>;
        })}
        {detected && !detected.length && <li className={`px-4 py-3 text-xs ${secondary}`}>
          No local model server is running on {where}. Start Ollama or LM Studio there, then scan again.</li>}
        {detected === null && <li className={`px-4 py-3 text-xs ${secondary}`}>
          {customServers.length ? `${customServers.length} server${customServers.length === 1 ? '' : 's'} added · ${modelCount(customServers)} models. ` : ''}
          Automatic detection needs the latest Aglit on {where}. You can still add a server by address.</li>}
      </ul>
      <details className="text-xs">
        <summary className={`cursor-pointer ${secondary}`}>Add a server by address</summary>
        <form className="mt-2 flex gap-2" onSubmit={event => { event.preventDefault(); void addServer(serverUrl); }}>
          <input value={serverUrl} onChange={event => { setServerUrl(event.target.value); setServerMessage(null); }} spellCheck={false}
            aria-label={`Server address on ${where}`} placeholder="http://localhost:8080"
            className={`min-w-0 flex-1 rounded-lg border ${line} bg-transparent px-3 py-2 text-sm`} />
          <button type="submit" className={rowButton} disabled={Boolean(serverBusy) || !serverUrl.trim()}>
            {serverBusy === serverUrl ? 'Adding…' : 'Add'}</button>
        </form>
      </details>
      {serverMessage && <p role={serverMessage.error ? 'alert' : 'status'} className={`text-xs ${serverMessage.error ? 'text-red-500' : 'text-emerald-600'}`}>{serverMessage.text}</p>}
    </section>
  </div>;
}
