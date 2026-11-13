import { Router, type Request, type Response, type NextFunction } from 'express';
import { container } from 'tsyringe';
import Ajv from 'ajv';
import { RUNTIME_API_ROUTE_DEFS, RUNTIME_API_COMPONENT_SCHEMAS } from '@aglit-ai/types/generated/runtime-api-types';
import type { ModelConnectionService } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { getAuthenticatedRemoteChannel } from '../middleware/remote-channel-principal';

const ajv = new Ajv({ strict: false, allErrors: false });
ajv.addFormat('uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const validators = new Map<string, ReturnType<Ajv['compile']>>();
export function validateModelOperation(operation: keyof typeof RUNTIME_API_ROUTE_DEFS, body: unknown) {
  let validate = validators.get(operation);
  if (!validate) { const schema = RUNTIME_API_ROUTE_DEFS[operation].requestBodySchema;
    if (!schema) throw Error('Model request schema missing');
    validate = ajv.compile({ ...schema, components: { schemas: RUNTIME_API_COMPONENT_SCHEMAS } });
    validators.set(operation,validate); }
  if (!validate(body)) throw Error('Invalid or unknown model connection inputs');
}
const validateResponse = ajv.compile(RUNTIME_API_COMPONENT_SCHEMAS.ModelResponseRequest);
export function validateNativeModelResponse(body: unknown) {
  if (!validateResponse(body)) throw Error('Invalid or unknown model response inputs: ' + JSON.stringify(validateResponse.errors));
}
export function createModelConnectionsRouter(deps: { service(email: string): Promise<ModelConnectionService> } = {
  service: async email => {
    const { FileStorageManager } = await import('../services/core/file-storage-manager');
    const { userModelConnections } = await import('../services/provider/user-model-connections');
    const storage=container.resolve(FileStorageManager);
    const { prepareSelectedUserModelConnection }=await import('../services/provider/model-connection-broker');
    await prepareSelectedUserModelConnection(storage);
    return userModelConnections(storage, email);
  },
}) {
  // Parent Remote Access router owns consolidated authentication/decryption.
  // Model authorization belongs here; Remote Access supplies its normal E2E channel.
  const router = Router();
  router.use((req: Request,res: Response,next: NextFunction) => {
    const remote = req as RemoteAccessRequest;
    if (!remote.remoteUser?.email || getAuthenticatedRemoteChannel(req)?.kind !== 'viewer' || !remote.encryptionKey)
      return res.status(403).json({ error: 'Authenticated encrypted model channel required' });
    if (Object.keys(req.query).some(key => !['deviceId','employeeId',...(req.method === 'DELETE' ? ['expected_revision'] : [])].includes(key)))
      return res.status(400).json({ error: 'Invalid model query' });
    res.setHeader('Cache-Control','no-store'); next();
  });
  const action = (operation: keyof typeof RUNTIME_API_ROUTE_DEFS | null, handle: (service: ModelConnectionService,req: any,res: Response) => Promise<unknown>) =>
    (req: Request,res: Response) => { void (async () => {
      const remote = req as RemoteAccessRequest & { decryptedBody?: unknown };
      const body = remote.decryptedBody ?? req.body;
      if (operation) { try { validateModelOperation(operation,body); } catch { return res.status(400).json({error:'Invalid or unknown model inputs'}); } }
      const service = await deps.service(remote.remoteUser!.email);
      return handle(service,{...req,body,params:req.params,query:req.query},res);
    })().catch(error => {
      console.warn('[ModelConnections] Request failed', error instanceof Error ? error.message : 'Unknown error');
      if (res.headersSent) { res.destroy(); return; }
      if (error?.code === 'MODEL_AUTHENTICATION_REQUIRED') return res.status(428).json({ error: 'model_authentication_required', challenge_id: error.challengeId, console_url: error.consoleUrl });
      const status = error?.code === 'MODEL_CONNECTION_CONFLICT' || /^Model connections changed/.test(error?.message ?? '') || error?.code === 'MODEL_CONNECTION_CHOICE' ? 409 : error?.code === 'MODEL_CONNECTION_UNAVAILABLE' ? 503 : 403;
      res.status(status).json({ error: status === 409 ? 'Model connection selection or revision changed' : status === 503 ? 'Model connection unavailable' : 'Model operation denied' });
    }); };
  router.put('/connections/pools',action('saveModelAccountPool',async(service,req,res)=>res.json(await service.savePool(req.body))));
  router.put('/connections/proxying',action('setModelProxying',async(service,req,res)=>res.json(await service.setProxying(req.body.enabled,req.body.expected_revision))));
  router.get('/connections',action(null,async(service,_req,res)=>res.json(await service.snapshot())));
  router.post('/connections',action('registerModelEndpoint',async(service,req,res)=>res.json(await service.register(req.body))));
  router.put('/connections/preference',action('setModelConnectionPreference',async(service,req,res)=>res.json(await service.prefer(req.body.connection_id,req.body.expected_revision))));
  router.put('/connections/publication',action('setModelEndpointPublication',async(service,req,res)=>res.json(await service.publish(req.body))));
  router.delete('/connections/:connection_id',action(null,async(service,req,res)=> {
    if (!/^[A-Za-z0-9._:-]{1,200}$/.test(req.params.connection_id) || !/^\d{1,12}$/.test(req.query.expected_revision ?? '')) return res.status(400).json({error:'Invalid model removal'});
    return res.json(await service.remove(req.params.connection_id,Number(req.query.expected_revision)));
  }));
  router.post('/catalog',action('getModelEndpointCatalog',async(service,_req,res)=>res.json(await service.catalog())));
  router.post('/credentials',action('getModelEndpointCredential',async(service,req,res)=>
    res.json(await service.credential(req.body.model,req.body.request_id,req.body.connection_id))));
  // Original req/res are retained for abort and backpressure; the existing sole
  // response writer seals all JSON and SSE records after this handler writes them.
  router.post('/responses',action('proxyModelResponses',async(service,req,res)=> {
    const cancellation = new AbortController(); const close = () => { if (!res.writableEnded) cancellation.abort(); };
    res.once('close',close); let result;
    const revocation = setInterval(() => { void service.assertPublished(req.body.model, req.body.connection_id).catch(() => cancellation.abort()); },1000);
    try {
      result = await service.dispatch(req.body,cancellation.signal,true);
      res.status(result.response.status); res.setHeader('Content-Type',result.response.headers.get('content-type') ?? 'application/json');
      if (result.response.headers.get('content-type')?.includes('text/event-stream')) res.flushHeaders();
      if (!result.response.body) throw Error('Model response missing');
      for await (const bytes of result.response.body as any) {
        if (!res.write(bytes)) await new Promise<void>((resolve,reject)=> {
          const done = () => { res.off('drain',drained);res.off('close',closed); };
          const drained = () => { done();resolve(); }, closed = () => { done();reject(Error('Model client closed')); };
          res.once('drain',drained);res.once('close',closed);
        });
      }
      res.end();
    } finally { clearInterval(revocation); cancellation.abort(); res.off('close',close); await result?.release(); }
  }));
  return router;
}
