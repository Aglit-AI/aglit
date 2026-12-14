import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { readSessionConfig } from '../services/chat/chat-history-service';
import { AGLIT_ACCOUNT_POOL_CONNECTION_ID } from '../services/provider/aglit-account-pool-connection';
import { container } from 'tsyringe';
import type { EmployeeManagementService } from '../services/agent/employee-management-service';
import { SystemSettingsService } from '../services/system-settings-service';
import { Router } from 'express';
import { RuntimeApiEndpoint, RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types';
import { requireLocalSdkHttpAuthorization } from '../middleware/local-sdk-http-authorization';
import { standardRateLimit } from '../middleware/rate-limit-middleware';
import { authorizeCustomerGuestSession, readCustomerGuestSessionJobState } from '../services/user/customer-guest-session-authority';
import { CustomerGuestNativeReadinessAuthority } from '../services/user/customer-guest-native-readiness-authority';
import { LocalHostTargetError } from '../standalone/local-host-shell-target';

export function createCustomerGuestSessionRouter(deps: Parameters<typeof authorizeCustomerGuestSession>[0]) {
  const router = Router();
  const readiness = new CustomerGuestNativeReadinessAuthority(deps);
  router.post(
    RUNTIME_API_ROUTE_DEFS[RuntimeApiEndpoint.READ_CUSTOMER_GUEST_SESSION_JOB_STATE].openApiPath,
    standardRateLimit, requireLocalSdkHttpAuthorization,
    async (req, res) => {
      try {
        if (process.env.AGLIT_LOCAL_GUEST !== '1' ||
            !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? ''))
          throw new LocalHostTargetError(403, 'local_customer_guest_required');
        const input = req.body;
        if (Object.keys(req.query).length || !input || typeof input !== 'object' || Array.isArray(input) ||
            Object.keys(input).join(',') !== 'sessionId' || typeof input.sessionId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(input.sessionId))
          throw new LocalHostTargetError(400, 'invalid_customer_guest_session_input');
        return res.json(await readCustomerGuestSessionJobState(deps, input.sessionId));
      } catch (error) {
        if (error instanceof LocalHostTargetError) return res.status(error.status).json({ error: error.message });
        return res.status(503).json({ error: 'customer_guest_session_observation_unavailable' });
      }
    }
  );
  router.post(
    RUNTIME_API_ROUTE_DEFS[RuntimeApiEndpoint.AUTHORIZE_CUSTOMER_GUEST_SESSION].openApiPath,
    standardRateLimit, requireLocalSdkHttpAuthorization,
    async (req, res) => {
      try {
        if (process.env.AGLIT_LOCAL_GUEST !== '1' ||
            !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? ''))
          throw new LocalHostTargetError(403, 'local_customer_guest_required');
        const input = req.body;
        if (Object.keys(req.query).length || !input || typeof input !== 'object' || Array.isArray(input))
          throw new LocalHostTargetError(400, 'invalid_customer_guest_session_input');
        const keys = Object.keys(input).sort().join(',');
        if (keys === 'action' && input.action === 'start') return res.json(await readiness.start());
        if (keys === 'action' && input.action === 'status') return res.json(await readiness.status());
        if (keys !== 'sessionId' || typeof input.sessionId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(input.sessionId))
          throw new LocalHostTargetError(400, 'invalid_customer_guest_session_input');
        const scope = await authorizeCustomerGuestSession(deps, input.sessionId);
        const model = req.headers['x-aglit-guest-pool-model'];
        if (model === undefined) return res.json(scope);
        if (!('local_installation_id' in scope) || typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(model))
          throw new LocalHostTargetError(403, 'guest_pool_selection_required');
        const receipt = await deps.storage.get<Record<string, unknown>>('customer-local-guest-configuration-v1', 'agent');
        if (typeof receipt?.employeeId !== 'string' || !receipt.employeeId.trim())
          throw new LocalHostTargetError(403, 'guest_pool_selection_required');
        const sessionPath = resolveSessionPath(deps.storage, { sessionId: input.sessionId, employeeId: receipt.employeeId });
        const config = readSessionConfig(sessionPath);
        const settings = config?.providerSettings;
        // A chat started from another device saves its model without a model account. Launch then
        // uses the account saved for the employee (or for this computer), so the same account is
        // read here; requiring it in the chat itself refused every such chat on a pool-only guest.
        let endpoint: string | undefined = settings?.chatEndpointId || undefined;
        if (!endpoint) {
          const saved = config?.modelConnectionSource === 'device'
            ? (await container.resolve(SystemSettingsService).getSettings()).providerSettings
            : (await container.resolve<EmployeeManagementService>('EmployeeManagementService')
                .getAgent(receipt.employeeId, { skipProviderHydration: true }))?.providerSettings;
          endpoint = saved?.chatEndpointId || undefined;
        }
        if (settings?.useModelProxy !== true || endpoint !== AGLIT_ACCOUNT_POOL_CONNECTION_ID || settings.chatModel !== model) {
          console.warn('[CustomerGuestSession] Team pool request refused', {
            sessionId: input.sessionId, requestedModel: model, chatModel: settings?.chatModel ?? null,
            useModelProxy: settings?.useModelProxy ?? null, chatAccount: settings?.chatEndpointId || null,
            savedAccount: endpoint ?? null, status: 403,
          });
          throw new LocalHostTargetError(403, 'guest_pool_selection_required');
        }
        return res.json({ ...scope, deviceId: getLocalSessionDeviceId() });
      } catch (error) {
        if (error instanceof LocalHostTargetError)
          return res.status(error.status).json({ error: error.message });
        console.warn('[CustomerGuestSession] Session authority unavailable', {
          reason: String(error instanceof Error ? error.message : error).slice(0, 300), status: 503,
        });
        return res.status(503).json({ error: 'customer_guest_session_unavailable' });
      }
    }
  );
  return router;
}
