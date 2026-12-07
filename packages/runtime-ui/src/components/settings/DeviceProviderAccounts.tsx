import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Loader2, Server } from 'lucide-react';
import type { RuntimeApi } from '@aglit-ai/types';
import { modelProxyAction } from '../setup/model-proxy-action';
import { customerProviderImages } from '../../../../host-setup-shared/src/ui/customerProviderImages';
import { useAgentSettingsDeviceId } from './agent-settings-action';
import { isModelAccountPrivate } from '../../config/modelAccountPrivacy';

type Catalog = RuntimeApi.GetAgentModelCatalogOutput;
type Account = NonNullable<Catalog['accounts']>[number];
type SignInProvider = 'codex' | 'claude' | 'grok' | 'muse' | 'antigravity';

/** The same providers, order and tiles as the setup page. */
const PROVIDERS: { id: SignInProvider; label: string; signIn: boolean }[] = [
  { id: 'codex', label: 'ChatGPT', signIn: true },
  { id: 'claude', label: 'Claude', signIn: true },
  { id: 'grok', label: 'Grok', signIn: true },
  { id: 'muse', label: 'Muse', signIn: true },
  { id: 'antigravity', label: 'Antigravity', signIn: true },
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
// Antigravity's own app serves its models (reported as Gemini models), so its account is matched by connection.
const isAntigravity = (account: Account) => {
  const id = account.source_connection_id ?? account.id;
  return id === 'local:antigravity' || id.startsWith('local:antigravity:');
};
const servesProvider = (account: Account, model: Account['models'][number], provider: SignInProvider) =>
  provider === 'antigravity' ? isAntigravity(account) : !isAntigravity(account) && model.provider === provider;
const providerAccounts = (catalog: Catalog | undefined, provider: SignInProvider) => localAccounts(catalog)
  .filter(account => !account.id.startsWith('local:custom:') && !isPool(account) && account.models.some(model => servesProvider(account, model, provider)));
const modelCount = (accounts: Account[], provider?: SignInProvider) =>
  new Set(accounts.filter(account => account.available).flatMap(account => account.models
    .filter(model => !provider || servesProvider(account, model, provider)).map(model => model.id))).size;
const identities = (catalog: Catalog, provider: SignInProvider) => new Set(providerAccounts(catalog, provider)
  .filter(account => account.available).map(account => JSON.stringify([account.id, account.account_key ?? ''])));

/** Each logo sits on its own brand background so every badge reads in light and dark themes. */
const BADGES: Record<SignInProvider, { background: string; fill?: boolean }> = {
  codex: { background: '#ffffff', fill: true },
  claude: { background: '#d97757', fill: true },
  grok: { background: '#ffffff' },
  muse: { background: '#ffffff' },
  antigravity: { background: '#ffffff', fill: true },
};

function ProviderTile({ id, label, connected, selected, disabled, note, onSelect }: {
  id: SignInProvider; label: string; connected: boolean; selected: boolean; disabled: boolean; note?: string; onSelect(): void;
}) {
  const badge = BADGES[id];
  return <button type="button" role="radio" aria-checked={selected} disabled={disabled} onClick={onSelect}
    aria-label={`${label}${connected ? ', signed in' : note ? `, ${note}` : ''}`}
    className={`flex flex-col items-center gap-2 rounded-2xl px-1 py-3 text-xs transition duration-150 motion-safe:active:scale-95
      focus-visible:outline focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-45
      ${selected ? 'bg-[var(--aglit-color-raised)]' : 'enabled:hover:bg-[var(--aglit-color-raised)]'}`}>
    <span className="relative">
      <span className="flex h-12 w-12 items-center justify-center overflow-hidden rounded-[14px] shadow-sm ring-1 ring-inset ring-black/10"
        style={{ backgroundColor: badge.background }}>
        <img src={customerProviderImages[id]} alt="" draggable={false}
          className={badge.fill ? 'h-full w-full object-cover' : 'h-7 w-7 object-contain'} />
      </span>
      {connected && <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500 text-white ring-2 ring-[var(--aglit-color-surface)]">
        <Check size={12} strokeWidth={3} aria-hidden="true" /></span>}
    </span>
    <span className="font-medium">{label}</span>
    <span className={`h-4 text-[11px] leading-4 ${secondary}`}>{connected ? 'Signed in' : note ?? ''}</span>
  </button>;
}

/** Turns provider tool failures into a next step the person can take on the target computer. */
function signInFailure(text: string, label: string, where: string) {
  if (/model_action must be one of|supports Claude, Codex and Grok|needs the latest Aglit/.test(text)) return `Signing in from here needs the latest Aglit on ${where}. Update Aglit there, then try again.`;
  if (/Grok CLI executable not found/.test(text)) return `Grok sign-in needs Grok Build on ${where}. Install it from x.ai/cli there, then try again.`;
  if (/executable not found|CLI not found/i.test(text)) return `${label} sign-in needs the ${label} app on ${where}. Install it there, then try again.`;
  if (isModelAccountPrivate()) return `Couldn’t open ${label} sign-in on ${where}. Try again.`;
  return text.replace(/\s*\[Tool Execution ID:[^\]]*\]/, '') || `Couldn’t open ${label} sign-in.`;
}

/**
 * Adds provider accounts and local model servers on a desktop computer, local or remote.
 * Sign-in opens in that computer's browser through its own model tool; credentials never
 * pass through this page. The dialog only reads the target computer's own accounts.
 */
export function DeviceProviderAccounts({ employeeId, remote, onChanged, onRemoteSignInOpened }: {
  employeeId: string; remote: boolean; onChanged?(): void;
  /** The provider page is open on the remote computer; the host can now show that computer's desktop. */
  onRemoteSignInOpened?(provider: string): void;
}) {
  const deviceId = useAgentSettingsDeviceId();
  return <DeviceProviderAccountsForTarget key={JSON.stringify([employeeId, deviceId])}
    employeeId={employeeId} deviceId={deviceId} remote={remote} onChanged={onChanged} onRemoteSignInOpened={onRemoteSignInOpened} />;
}

function DeviceProviderAccountsForTarget({ employeeId, deviceId, remote, onChanged, onRemoteSignInOpened }: {
  employeeId: string; deviceId?: string; remote: boolean; onChanged?(): void; onRemoteSignInOpened?(provider: string): void;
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
      // Hand off to that computer's desktop, where the provider page is now open.
      if (remote && onRemoteSignInOpened) { onRemoteSignInOpened(provider); return; }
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
      if (generation.current === current) setRowMessage({ provider, error: true,
        text: signInFailure(failure instanceof Error ? failure.message : '', label, where) });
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

    <div role="radiogroup" aria-label="Model providers" aria-busy={loading} className="grid grid-cols-3 gap-1 sm:grid-cols-5">
      {PROVIDERS.map(({ id, label, signIn: canSignIn }) => {
        const connected = modelCount(providerAccounts(catalog, id), id) > 0;
        return <ProviderTile key={id} id={id} label={label} connected={connected} selected={pending?.provider === id}
          note={loading && !catalog ? 'Checking…' : !canSignIn && !connected ? 'Coming soon' : undefined}
          disabled={(!canSignIn && !connected) || Boolean(pending) || (loading && !catalog) || Boolean(loadError && !catalog)}
          onSelect={() => { if (canSignIn) void signIn(id, label); }} />;
      })}
    </div>
    {(() => {
      const provider = PROVIDERS.find(value => value.id === (pending?.provider ?? rowMessage?.provider));
      if (!provider) return null;
      const accounts = providerAccounts(catalog, provider.id);
      const count = modelCount(accounts, provider.id);
      return <div className={`rounded-xl border ${line} px-4 py-3 text-sm`}>
        {pending ? <div className="flex items-center gap-3">
          <Loader2 size={14} aria-hidden="true" className="shrink-0 animate-spin" />
          <p role="status" className="min-w-0 flex-1">{pending.phase === 'starting'
            ? `Opening ${provider.label} sign-in on ${where}…`
            : `Finish signing in to ${provider.label} in ${where}’s browser. This updates on its own.`}</p>
          <button type="button" className={rowButton} onClick={cancel}>Cancel</button>
        </div> : rowMessage && <p role={rowMessage.error ? 'alert' : 'status'} className={rowMessage.error ? 'text-red-500' : 'text-emerald-600'}>
          {!rowMessage.error && <Check size={14} aria-hidden="true" className="mr-1 inline" />}{rowMessage.text}
          {!rowMessage.error && count > 0 ? ` ${count} model${count === 1 ? '' : 's'} from ${accounts.length} account${accounts.length === 1 ? '' : 's'}.` : ''}</p>}
      </div>;
    })()}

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
