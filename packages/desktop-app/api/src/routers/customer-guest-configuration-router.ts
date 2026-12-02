import { Router } from 'express';
import { RUNTIME_API_ROUTE_DEFS, RuntimeApiEndpoint } from '@aglit-ai/types';
import { requireLocalSdkHttpAuthorization } from '../middleware/local-sdk-http-authorization';
import { standardRateLimit } from '../middleware/rate-limit-middleware';
import { CustomerGuestConfigurationService } from '../services/user/customer-guest-configuration-service';
import { LocalHostTargetError } from '../standalone/local-host-shell-target';

export function createCustomerGuestConfigurationRouter(service: CustomerGuestConfigurationService) {
  const router = Router();
  router.post(RUNTIME_API_ROUTE_DEFS[RuntimeApiEndpoint.CONFIGURE_CUSTOMER_GUEST].openApiPath,
    standardRateLimit, requireLocalSdkHttpAuthorization, async (req, res) => {
      try {
        if (process.env.AGLIT_LOCAL_GUEST !== '1' || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? ''))
          throw new LocalHostTargetError(403, 'local_customer_guest_required');
        const input = req.body;
        if (Object.keys(req.query).length || !input || typeof input !== 'object' || Array.isArray(input))
          throw new LocalHostTargetError(400, 'invalid_guest_configuration');
        const keys = Object.keys(input).sort().join(',');
        if (keys === 'action' && input.action === 'browser-readiness') return res.json(await service.browserReadiness());
        if (keys === 'action' && input.action === 'authorize') return res.json(await service.authorize());
        const pool = keys === 'action,employeeName,grantId,model,modelSource,provider,systemPrompt';
        if ((keys !== 'action,employeeName,grantId,model,provider,systemPrompt' && !pool) || input.action !== 'configure' ||
            (pool && (input.modelSource !== 'account-pool' || input.provider !== 'codex')) ||
            typeof input.grantId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(input.grantId) ||
            typeof input.employeeName !== 'string' || !input.employeeName.trim() || input.employeeName.length > 100 ||
            typeof input.systemPrompt !== 'string' || input.systemPrompt.length > 16000 ||
            !['codex', 'grok', 'claude', 'muse', 'antigravity'].includes(input.provider) || typeof input.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(input.model))
          throw new LocalHostTargetError(400, 'invalid_guest_configuration');
        return res.json(await service.configure(input));
      } catch (error) {
        if (error instanceof LocalHostTargetError) return res.status(error.status).json({ error: error.message });
        return res.status(503).json({ error: 'guest_configuration_unavailable' });
      }
    });
  return router;
}
