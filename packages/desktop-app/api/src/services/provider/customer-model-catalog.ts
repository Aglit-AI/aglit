import { selectCodexAccountModel } from '@aglit-ai/runtime-api/provider/account-model';
import { isProviderDefaultModelSelection } from '@aglit-ai/types';
type Model = Readonly<{ id: string; name: string; provider: string }>;
export type CustomerModelCatalog = Readonly<{ models: readonly Model[]; defaultModel: string | null }>;
type Binding = {
  read(): Promise<CustomerModelCatalog>;
  snapshot: CustomerModelCatalog | null;
};
const globals = globalThis as typeof globalThis & { __aglitCustomerModelCatalogV1?: { binding?: Binding } };
const shared = globals.__aglitCustomerModelCatalogV1 ??= {};
const unavailable = () => new Error('Connected account model catalog unavailable');
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** Installed only by the admitted native supervisor. Neither environment claims
 * nor an HTTP request can create a catalog binding. The token stays native. */
export function mountCustomerModelCatalog(deps: {
  environment: Readonly<Record<string, string>> | (() => Readonly<Record<string, string>>);
  signal: AbortSignal; assertOwner(): Promise<void>;
}) {
  if (shared.binding || deps.signal.aborted) throw unavailable();
  // Only native composition can supply a live private connection reader. Pin one
  // admitted connection per request; a replacement while reading never publishes a snapshot.
  const connection = () => {
    const environment = typeof deps.environment === 'function' ? deps.environment() : deps.environment;
    const base = new URL(environment.AGLIT_LOCAL_MODEL_PROXY_BASE_URL);
    const token = environment.AGLIT_PROXY_DUMMY_TOKEN;
    if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || !base.port || base.username || base.password ||
        base.search || base.hash || !['', '/', '/v1', '/backend-api/codex'].includes(base.pathname) ||
        typeof token !== 'string' || !token || token.length > 4096 || /[\x00-\x1f\x7f]/.test(token)) throw unavailable();
    const url = new URL(base.pathname === '/' || !base.pathname ? '/v1/models' : base.pathname + '/models', base.origin);
    return { url, token };
  };
  connection();
  const lifetime = new AbortController();
  let pending: Promise<CustomerModelCatalog> | undefined;
  const current: Binding = { snapshot: null, read: () => pending ??= (async () => {
    current.snapshot = null;
    const requestLifetime = new AbortController(), stop = () => requestLifetime.abort();
    const timer = setTimeout(stop, 15000);
    lifetime.signal.addEventListener('abort', stop, { once: true });
    if (lifetime.signal.aborted) stop();
    try {
      await deps.assertOwner();
      if (shared.binding !== current || lifetime.signal.aborted) throw unavailable();
      const admitted = connection();
      const response = await fetch(admitted.url, { redirect: 'error', headers: { authorization: 'Bearer ' + admitted.token },
        signal: requestLifetime.signal });
      try {
        if (!response.ok || Number(response.headers.get('content-length') ?? 0) > 262144) throw unavailable();
        const reader = response.body?.getReader(); if (!reader) throw unavailable();
        const chunks: Uint8Array[] = []; let size = 0;
        try {
          for (;;) { const next = await reader.read(); if (next.done) break;
            size += next.value.byteLength; if (size > 262144) throw unavailable(); chunks.push(next.value); }
          const data = object(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          if (!data || data.object !== 'list' || !Array.isArray(data.data) || data.data.length > 512) throw unavailable();
          const seen = new Set<string>();
          const models = data.data.map(value => {
            const model = object(value);
            if (!model || typeof model.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model.id) ||
                seen.has(model.id) || typeof model.owned_by !== 'string' || !/^[a-z][a-z0-9._-]{0,63}$/.test(model.owned_by)) throw unavailable();
            seen.add(model.id);
            return Object.freeze({ id: model.id, provider: model.owned_by as string,
              name: typeof model.name === 'string' && model.name.trim() && model.name.length <= 200 ? model.name : model.id });
          });
          if (data.default_model !== null && (typeof data.default_model !== 'string' || !seen.has(data.default_model))) throw unavailable();
          await deps.assertOwner();
          if (shared.binding !== current || lifetime.signal.aborted) throw unavailable();
          const latest = connection();
          if (latest.url.href !== admitted.url.href || latest.token !== admitted.token) throw unavailable();
          return current.snapshot = Object.freeze({ models: Object.freeze(models), defaultModel: data.default_model as string | null });
        } finally { await reader.cancel().catch(() => undefined); }
      } finally { await response.body?.cancel().catch(() => undefined); }
    } catch { current.snapshot = null; throw unavailable(); }
    finally { clearTimeout(timer); lifetime.signal.removeEventListener('abort', stop); stop(); }
  })().finally(() => { pending = undefined; }) };
  const close = () => {
    lifetime.abort(); current.snapshot = null;
    if (shared.binding === current) shared.binding = undefined;
    deps.signal.removeEventListener('abort', close);
  };
  shared.binding = current; deps.signal.addEventListener('abort', close, { once: true });
  if (deps.signal.aborted) close();
  return close;
}

export const hasCustomerModelCatalog = () => shared.binding !== undefined;
export const readCustomerModelCatalog = (): Promise<CustomerModelCatalog | null> => shared.binding ? shared.binding.read() : Promise.resolve(null);
export const customerModelCatalogSnapshot = (): CustomerModelCatalog | null => shared.binding?.snapshot ?? null;

export async function assertCustomerModelSelection(provider: unknown, model: unknown): Promise<void> {
  if (!shared.binding) return;
  const catalog = await readCustomerModelCatalog();
  if (provider !== 'codex' || typeof model !== 'string' || !catalog?.models.some(value => value.id === model))
    throw new Error('Selected model is unavailable for the connected account');
}

/** Account labels select models; every execution uses the Codex harness. */
export async function resolveCustomerHarnessSelection(options: {
  provider: string;
  model?: string | null;
}): Promise<{ provider: 'codex'; model: string } | null> {
  if (!hasCustomerModelCatalog()) {
    if (options.provider === 'codex' || options.provider === 'aglit') return null;
    throw new Error('Connect an account with a verified model catalog to use this provider through Codex');
  }
  const catalog = await readCustomerModelCatalog();
  // Aglit is account indirection. Once a user connection is mounted, both an
  // explicit model and automatic selection belong to that same fresh catalog.
  const provider = options.provider === 'aglit' ? 'codex' : options.provider;
  const model = options.provider === 'aglit' && ['smart-auto', 'auto'].includes(options.model ?? '')
    ? null : options.model;
  if (provider !== 'codex' && !catalog?.models.some(model => model.provider === provider)) {
    throw new Error('Selected provider is unavailable for the connected account');
  }
  return catalog ? selectCodexAccountModel({
    provider,
    model: isProviderDefaultModelSelection(model) ? null : model,
    catalog,
  }) : null;
}
