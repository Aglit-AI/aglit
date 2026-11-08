import { createRuntimeApiClient, RuntimeApiEndpoint } from '@aglit-ai/types';
import * as Crypto from 'expo-crypto';
import { createMobileCodexMemories } from './mobileCodexMemories';
import type { MobileEmployee } from './personalTeamTasks';
import { performVerifiedMobileDeviceRequest, type NativeDeviceAssetContext } from '../utils/verifiedMobileDeviceRequest';

export type SharedCodexTokens = { accessToken: string; chatgptAccountId: string };
export type MobileSharedCodexModels = ReturnType<typeof createMobileSharedCodexModels>;
type Employee = MobileEmployee;
const validId = (value: unknown, maximum = 256): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= maximum && !/[\x00-\x20\x7f]/.test(value);

/** Native capability only. Credentials never enter a WebView, tool response, or persisted setting. */
export function createMobileSharedCodexModels(
  getContext: () => NativeDeviceAssetContext, roster: () => Employee[],
  ensureSession: (deviceId: string, signal?: AbortSignal, interactive?: boolean) => Promise<void>
) {
  const request = async (deviceId: string, operation: 'catalog' | 'credential', body: unknown, signal?: AbortSignal, interactive = true) => {
    if (signal?.aborted) throw new Error('Shared model request stopped');
    const captured = getContext();
    if (!captured.accountId || !captured.deviceIds.includes(deviceId) || !roster().some(row => row.id === deviceId))
      throw new Error('Shared model computer unavailable');
    await ensureSession(deviceId, signal, interactive);
    if (signal?.aborted) throw new Error('Shared model request stopped');
    const current = getContext();
    if (current.accountId !== captured.accountId || current.scopeId !== captured.scopeId)
      throw new Error('Shared model account changed');
    const client = createRuntimeApiClient({ baseUrl: current.runtimeBaseUrl, context: 'remote' });
    const endpoint = operation === 'catalog' ? RuntimeApiEndpoint.GET_MODEL_ENDPOINT_CATALOG : RuntimeApiEndpoint.GET_MODEL_ENDPOINT_CREDENTIAL;
    const path = new URL(client.url(endpoint, {}));
    path.searchParams.set('deviceId', deviceId);
    const result = await performVerifiedMobileDeviceRequest(current.scopeId, deviceId, { method: 'POST', path: path.href, body }, () => ({ ...getContext(), ...(signal ? { signal } : {}) }));
    const latest = getContext();
    if (latest.accountId !== captured.accountId || latest.scopeId !== captured.scopeId || !roster().some(row => row.id === deviceId))
      throw new Error('Shared model account changed');
    return result;
  };
  const catalog = async (deviceId: string, signal?: AbortSignal, interactive = true) => {
    const result = await request(deviceId, 'catalog', {}, signal, interactive);
    if (result.object !== 'list' || !Array.isArray(result.data) || result.data.length > 512)
      throw new Error('Shared model catalog unavailable');
    const models = result.data.filter((row: any) => row?.provider === 'codex' && row.transport === 'provider-credential');
    if (models.some((row: any) => !validId(row.id, 128) || typeof row.name !== 'string' || row.name.length > 200) ||
        new Set(models.map((row: any) => row.id)).size !== models.length) throw new Error('Invalid shared model catalog');
    return models.map((row: any) => ({ id: row.id as string, name: row.name as string, provider: 'codex' as const }));
  };
  return {
    memories:createMobileCodexMemories(getContext,roster,ensureSession),
    catalog,
    async connections() {
      // Reuse native pins/enrollment even when login restored no live device session.
      // Discovery never opens a verification UI or changes the selected computer.
      const captured = getContext();
      const employees = roster().slice(0, 64);
      const rows: Array<{ id: string; name: string; kind: 'remote'; device_id: string; available: boolean;
        models: Array<{ id: string; name: string; provider: 'codex' }> } | undefined> = new Array(employees.length);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      let next = 0;
      const discover = async () => {
        while (!controller.signal.aborted && next < employees.length) {
          const index = next++;
          try {
            const models = await catalog(employees[index].id, controller.signal, false);
            // Only the owner's current published catalog establishes a model source.
            // Enrollment and pairing establish transport access, not proxy delegation.
            if (models.length) rows[index] = { id: 'remote:' + employees[index].id,
              name: 'Proxy through ' + employees[index].name, kind: 'remote',
              device_id: employees[index].id, available: true, models };
          } catch { /* Failed or revoked discovery cannot fabricate a model connection. */ }
        }
      };
      try { await Promise.all([discover(), discover(), discover(), discover()]); }
      finally { clearTimeout(timer); }
      const current = getContext();
      if (current.accountId !== captured.accountId || current.scopeId !== captured.scopeId)
        throw new Error('Shared model account changed');
      return rows.filter((row): row is NonNullable<typeof row> => Boolean(row &&
        current.deviceIds.includes(row.device_id) && roster().some(employee => employee.id === row.device_id)));
    },
    async tokens(deviceId: string, model: string, requestId: string, expected?: { ownerId: string; accountId: string; upstreamId: string }, signal?: AbortSignal) {
      if (!validId(model, 128) || !/^[a-f0-9-]{36}$/.test(requestId)) throw new Error('Invalid shared model selection');
      const result = await request(deviceId, 'credential', { model, request_id: requestId }, signal);
      if (result.provider !== 'codex' || result.baseUrl !== 'https://chatgpt.com/backend-api/codex' ||
          !validId(result.apiKey, 65536) || !validId(result.upstreamAccountId) || !validId(result.ownerId) || !validId(result.accountId) ||
          !Array.isArray(result.models) || !result.models.some((row: any) => row?.id === model && row.gatewayModel === model) ||
          result.expiresAt !== undefined && (typeof result.expiresAt !== 'number' || result.expiresAt <= Date.now()))
        throw new Error('Published shared Codex account unavailable');
      const identity = { ownerId: result.ownerId, accountId: result.accountId, upstreamId: result.upstreamAccountId };
      if (expected && Object.keys(identity).some(key => identity[key as keyof typeof identity] !== expected[key as keyof typeof identity]))
        throw new Error('Original shared model account changed');
      return { identity, tokens: { accessToken: result.apiKey, chatgptAccountId: result.upstreamAccountId } satisfies SharedCodexTokens };
    },
    requestId: () => Crypto.randomUUID(),
  };
}
