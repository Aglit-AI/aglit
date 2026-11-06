import { Router } from 'express';
import { RuntimeApiEndpoint, RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { oauthAuth, type AuthenticatedRequest } from '../middleware/oauth-auth-middleware';
import { requireLocalSdkHttpAuthorization } from '../middleware/local-sdk-http-authorization';
import { standardRateLimit } from '../middleware/rate-limit-middleware';
import { customerHostPrincipal } from '../services/user/customer-host-owner';
import {
  CustomerHostSessionService,
  parseCustomerHostRequest,
} from '../services/user/customer-host-session-service';
import { LocalHostTargetError } from '../standalone/local-host-shell-target';

export function createCustomerHostSessionRouter(
  storage: FileStorageManager,
  service: CustomerHostSessionService
) {
  const router = Router();
  router.post(
    RUNTIME_API_ROUTE_DEFS[RuntimeApiEndpoint.CONTROL_CUSTOMER_HOST_SESSION].openApiPath,
    standardRateLimit,
    requireLocalSdkHttpAuthorization,
    oauthAuth(storage, false),
    async (req: AuthenticatedRequest, res) => {
      try {
        // Use the transport peer, never proxy headers or caller-reported machine identity.
        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? ''))
          throw new LocalHostTargetError(403, 'local_customer_ingress_required');
        if (Object.keys(req.query).length)
          throw new LocalHostTargetError(400, 'unexpected_host_query');
        const principal = await customerHostPrincipal(storage, req);
        const request = parseCustomerHostRequest(req.body);
        const result =
          request.action === 'approve'
            ? await service.approve(principal, request.employee_id, request.session_id)
            : await service.execute(principal, request.lease_id, request.request);
        return res.json(result);
      } catch (error) {
        if (error instanceof LocalHostTargetError)
          return res.status(error.status).json({ error: error.message });
        // Never serialize storage, credentials or native errors.
        return res.status(503).json({ error: 'customer_host_binding_unavailable' });
      }
    }
  );
  return router;
}
