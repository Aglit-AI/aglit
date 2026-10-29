import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { ResponseBody } from '@aglit-ai/types/generated/desktop-api-types';

type Endpoints = ResponseBody<'/system/model-endpoints', 'get'>;
const unavailable = () => new Error('Managed model endpoint unavailable');

/** Discovery only. Inference continues through the existing Aglit signed transport.
 * Never return the signer URL, private key, bearer token or request signatures. */
export async function readManagedModelEndpoints(
  environment: NodeJS.ProcessEnv = process.env,
  defaultModel?: string,
  supportedCodexModels?: readonly string[],
): Promise<Endpoints> {
  const deviceId = environment.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim();
  if (environment.AGLIT_MANAGED_DEVICE !== '1' || !deviceId) return { endpoints: [] };
  const base = new URL(environment.AGLIT_LOCAL_MODEL_PROXY_BASE_URL || 'http://127.0.0.1:49281/backend-api/codex');
  if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || !base.port ||
      base.username || base.password || base.search || base.hash ||
      !['/', '/v1', '/backend-api/codex'].includes(base.pathname.replace(/\/$/, '') || '/')) throw unavailable();
  const signal = AbortSignal.timeout(10_000);
  const read = async (pathname: string, maxBytes = 262144) => {
    const response = await fetch(new URL(pathname, base.origin), { redirect: 'error', signal });
    try {
      if (!response.ok || Number(response.headers.get('content-length') ?? 0) > maxBytes) throw unavailable();
      const reader = response.body?.getReader();
      if (!reader) throw unavailable();
      const chunks: Uint8Array[] = []; let size = 0;
      try {
        for (;;) {
          const next = await reader.read(); if (next.done) break;
          size += next.value.byteLength; if (size > maxBytes) throw unavailable(); chunks.push(next.value);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } finally { await reader.cancel().catch(() => undefined); }
    } finally { await response.body?.cancel().catch(() => undefined); }
  };
  const health = await read('/health');
  if (health?.ok !== true || health.authMode !== 'managed-device' || health.deviceId !== deviceId ||
      health.authenticatedPreflightVersion !== 1) throw unavailable();
  // Native discovery advertises the models accepted by the installed Codex CLI.
  // The generic OpenAI list can retain retired GPT names; do not offer those.
  const cli = JSON.parse(readFileSync(createRequire(__filename).resolve('@openai/codex/package.json'), 'utf8'));
  if (cli.name !== '@openai/codex' || typeof cli.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(cli.version)) throw unavailable();
  const [catalog, native] = await Promise.all([
    read('/v1/models'), read('/backend-api/codex/models?client_version=' + encodeURIComponent(cli.version), 1048576),
  ]);
  if (!Array.isArray(native?.models) || native.models.length > 512) throw unavailable();
  const codexModels = native.models.filter((model: Record<string, unknown>) =>
    model.visibility === 'list' && model.supported_in_api === true &&
    (!supportedCodexModels || supportedCodexModels.includes(model.slug as string)))
    .map((model: Record<string, unknown>) => ({ id: model.slug, name: model.display_name }));
  if (catalog?.object !== 'list' || !Array.isArray(catalog.data) || catalog.data.length > 512) throw unavailable();
  const seen = new Set<string>();
  const models = [...codexModels, ...catalog.data.filter((model: Record<string, unknown>) => model?.owned_by !== 'openai')].map((model: Record<string, unknown>) => {
    if (!model || typeof model.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model.id) ||
        seen.has(model.id)) throw unavailable();
    seen.add(model.id);
    return { id: model.id, displayName: typeof model.name === 'string' && model.name.length <= 200 ? model.name : model.id };
  });
  if (!models.length) throw unavailable();
  const preferred = models.findIndex((model: { id: string }) => model.id === (catalog.default_model ?? defaultModel));
  if (preferred > 0) models.unshift(...models.splice(preferred, 1));
  return { endpoints: [{ chatProvider: 'aglit', endpoint: {
    id: 'aglit-model-proxy', name: 'Aglit Model Proxy', providerName: 'Aglit',
    endpointUrl: 'https://models.aglit.ai', capabilities: ['chat'], headers: [],
    models: { chat: models }, isHealthy: true, lastVerifiedAt: new Date().toISOString(),
  } }] };
}
