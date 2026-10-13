import { Router } from 'express';
import { RuntimeApiEndpoint, RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types';
import { requireLocalSdkHttpAuthorization } from '../middleware/local-sdk-http-authorization';
import { standardRateLimit } from '../middleware/rate-limit-middleware';
import { authorizeCustomerGuestSession } from '../services/user/customer-guest-session-authority';
import { CustomerGuestNativeReadinessAuthority } from '../services/user/customer-guest-native-readiness-authority';
import { LocalHostTargetError } from '../standalone/local-host-shell-target';

export function createCustomerGuestSessionRouter(deps: Parameters<typeof authorizeCustomerGuestSession>[0]) {
  const router = Router();
  const readiness = new CustomerGuestNativeReadinessAuthority(deps);
  router.post(
    RUNTIME_API_ROUTE_DEFS[RuntimeApiEndpoint.AUTHORIZE_CUSTOMER_GUEST_SESSION].openApiPath,
    standardRateLimit, requireLocalSdkHttpAuthorization,
    async (req, res) => {
      try {
        if (process.env.AGLIT_LOCAL_GUEST !== '1' ||
            !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? ''))
          throw new LocalHostTargetError(403, 'local_customer_guest_required');
        const input = req.body;
        if (Object.keys(req.query).length || !input || typeof input !== 'object' || Array.isArray(input) ||
            !(['sessionId', 'action,sessionId'].includes(Object.keys(input).sort().join(','))) ||
            ('action' in input && !['start', 'status'].includes(input.action)) || typeof input.sessionId !== 'string' ||
            !/^[A-Za-z0-9._-]{1,128}$/.test(input.sessionId))
          throw new LocalHostTargetError(400, 'invalid_customer_guest_session_input');
        if (input.action === 'start') return res.json(await readiness.start(input.sessionId));
        if (input.action === 'status') return res.json(await readiness.status(input.sessionId));
        return res.json(await authorizeCustomerGuestSession(deps, input.sessionId));
      } catch (error) {
        if (error instanceof LocalHostTargetError)
          return res.status(error.status).json({ error: error.message });
        return res.status(503).json({ error: 'customer_guest_session_unavailable' });
      }
    }
  );
  return router;
}
