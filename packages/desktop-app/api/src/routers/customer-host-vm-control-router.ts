import { Router } from 'express';
import { RuntimeApiEndpoint, RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types';
import type { parseCustomerHostVmControlExchangeInput } from '../../../../host-setup-shared/src/contracts/customer-host-vm-control';
import { requireLocalSdkHttpAuthorization } from '../middleware/local-sdk-http-authorization';
import { standardRateLimit } from '../middleware/rate-limit-middleware';
import { exchangeCustomerHostVmControl } from '../services/user/customer-host-vm-control';
import { LocalHostTargetError } from '../standalone/local-host-shell-target';

/** Native composition supplies the shared parser without widening API rootDir. */
export function createCustomerHostVmControlRouter(deps: Parameters<typeof exchangeCustomerHostVmControl>[0] & {
  parseInput: typeof parseCustomerHostVmControlExchangeInput;
}) {
  const router = Router();
  router.post(RUNTIME_API_ROUTE_DEFS[RuntimeApiEndpoint.EXCHANGE_CUSTOMER_HOST_VM_CONTROL].openApiPath,
    standardRateLimit, requireLocalSdkHttpAuthorization, async (req, res) => {
      try {
        if (process.env.AGLIT_LOCAL_GUEST !== '1' || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? ''))
          throw new LocalHostTargetError(403, 'original_local_guest_transport_required');
        if (Object.keys(req.query).length) throw new LocalHostTargetError(400, 'invalid_host_vm_control_input');
        let input: ReturnType<typeof parseCustomerHostVmControlExchangeInput>;
        try { input = deps.parseInput(req.body); }
        catch { throw new LocalHostTargetError(400, 'invalid_host_vm_control_input'); }
        res.setHeader('cache-control', 'no-store');
        const result=await exchangeCustomerHostVmControl(deps,input);
        if(req.headers['x-aglit-vm-disk-control']==='resize-queued-v1')res.setHeader('x-aglit-vm-disk-control','resize-queued-v1');
        if(req.headers['x-aglit-host-capacity']==='raw-v1')res.setHeader('x-aglit-host-capacity','raw-v1');
        return res.json(result);
      } catch (error) {
        if (error instanceof LocalHostTargetError) return res.status(error.status).json({ error: error.message });
        return res.status(503).json({ error: 'original_host_vm_control_unavailable' });
      }
    });
  return router;
}
