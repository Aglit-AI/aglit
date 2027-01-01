import { poolEligibleAccounts } from '../services/provider/team-pool-reserve';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { container } from 'tsyringe';
import Ajv from 'ajv';
import { RUNTIME_API_ROUTE_DEFS, RUNTIME_API_COMPONENT_SCHEMAS } from '@aglit-ai/types/generated/runtime-api-types';
import type { ModelConnectionService } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { getAuthenticatedRemoteChannel } from '../middleware/remote-channel-principal';
import { checkTeamEmailAccess } from '../services/auth/team-email-access';
import { currentModelOwner, userModelConnections } from '../services/provider/user-model-connections';
import { teamPoolCatalog, teamPoolHost, transientPoolFailure } from '../services/provider/team-model-account-pool';
import { FileStorageManager } from '../services/core/file-storage-manager';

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
  const teamSession = async (email: string, teamId: string) => {
    const storage = container.resolve(FileStorageManager);
    const { prepareSelectedUserModelConnection } = await import('../services/provider/model-connection-broker');
    await prepareSelectedUserModelConnection(storage);
    const owner = await currentModelOwner(storage);
    const service = await userModelConnections(storage, owner.email);
    const read = async () => {
      await service.assertCurrentOwner();
      const [host, allowed] = await Promise.all([
        teamPoolHost(storage, owner.token, teamId),
        checkTeamEmailAccess(storage, email),
      ]);
      if (!allowed) throw Error('Current team membership required');
      await service.assertCurrentOwner();
      return host.pool.accounts.filter(ref => ref.deviceId === host.deviceId).map(ref => ref.connectionId);
    };
    return { service, read, root: storage.userDataPath, personal: owner.email === email.trim().toLowerCase() };
  };
  const action = (operation: keyof typeof RUNTIME_API_ROUTE_DEFS | null, handle: (service: ModelConnectionService,req: any,res: Response) => Promise<unknown>) =>
    (req: Request,res: Response) => { void (async () => {
      const remote = req as RemoteAccessRequest & { decryptedBody?: unknown };
      const body = remote.decryptedBody ?? req.body;
      if (operation) { try { validateModelOperation(operation,body); } catch { return res.status(400).json({error:'Invalid or unknown model inputs'}); } }
      const teamId = (body as { team_id?: string } | undefined)?.team_id;
      if (teamId && (operation === 'syncProviderAccountFolder' || operation === 'proxyModelResponses')) {
        const team = await teamSession(remote.remoteUser!.email, teamId);
        return handle(team.service, { ...req, body, team }, res);
      }
      const service = await deps.service(remote.remoteUser!.email);
      return handle(service,{...req,body,params:req.params,query:req.query},res);
    })().catch(error => {
      console.warn('[ModelConnections] Request failed', error instanceof Error ? error.message : 'Unknown error');
      if (res.headersSent) { res.destroy(); return; }
      if (error?.code === 'MODEL_AUTHENTICATION_REQUIRED') return res.status(428).json({ error: 'model_authentication_required', challenge_id: error.challengeId, console_url: error.consoleUrl });
      // A 403 tells the peer to defer renewals for five minutes. Keep real
      // denials intact, but let transient sync failures use the short retry.
      if (operation === 'syncProviderAccountFolder' && transientPoolFailure(error))
        return res.status(503).json({ error: 'Model connection unavailable' });
      const status = error?.code === 'MODEL_CONNECTION_CONFLICT' || /^Model connections changed/.test(error?.message ?? '') || error?.code === 'MODEL_CONNECTION_CHOICE' ? 409 : error?.code === 'MODEL_CONNECTION_UNAVAILABLE' ? 503 : 403;
      res.status(status).json({ error: status === 409 ? 'Model connection selection or revision changed' : status === 503 ? 'Model connection unavailable' : 'Model operation denied' });
    }); };
  router.put('/connections/proxying',action('setModelProxying',async(service,req,res)=>res.json(await service.setProxying(req.body.enabled,req.body.expected_revision))));
  router.get('/connections',action(null,async(service,_req,res)=>res.json(await service.snapshot())));
  router.post('/connections',action('registerModelEndpoint',async(service,req,res)=>res.json(await service.register(req.body))));
  router.put('/connections/preference',action('setModelConnectionPreference',async(service,req,res)=>res.json(await service.prefer(req.body.connection_id,req.body.expected_revision))));
  router.put('/connections/publication',action('setModelEndpointPublication',async(service,req,res)=>res.json(await service.publish(req.body))));
  router.delete('/connections/:connection_id',action(null,async(service,req,res)=> {
    if (!/^[A-Za-z0-9._:-]{1,200}$/.test(req.params.connection_id) || !/^\d{1,12}$/.test(req.query.expected_revision ?? '')) return res.status(400).json({error:'Invalid model removal'});
    return res.json(await service.remove(req.params.connection_id,Number(req.query.expected_revision)));
  }));
  router.post('/provider-accounts/sync',action('syncProviderAccountFolder',async(service,req,res)=>{
    if (req.body.part === 'manifest') {
      if (!req.team) return res.json(await service.catalog());
      const ids: string[] = await req.team.read();
      const accounts = ids.length ? await service.detectedAccounts(ids) : [];
      const current: string[] = await req.team.read();
      const eligible = await poolEligibleAccounts(req.team.root, accounts);
      return res.json(teamPoolCatalog(eligible.filter(account => ids.includes(account.id) && current.includes(account.id))));
    }
    const { issueProviderAccounts } = await import('../services/provider/provider-account-grants');
    return res.json(await issueProviderAccounts(container.resolve(FileStorageManager),service,req.body,
      req.team ? { teamId: req.body.team_id, readPoolAccounts: req.team.read } : undefined));
  }));
  // Original req/res are retained for abort and backpressure; the existing sole
  // response writer seals all JSON and SSE records after this handler writes them.
  router.post('/responses',action('proxyModelResponses',async(service,req,res)=> {
    const cancellation = new AbortController(); const close = () => { if (!res.writableEnded) cancellation.abort(); };
    res.once('close',close); let result;
    const { connection_id: accountId, team_id: _teamId, ...responseRequest } = req.body;
    const assertCurrent = async () => {
      if (!req.team) { await service.assertPublished(req.body.model, accountId); return; }
      const refs: string[] = await req.team.read();
      if (!accountId || !refs.includes(accountId)) throw Error('This model account is not in the team pool');
    };
    let checking = false;
    const revocation = setInterval(() => {
      if (checking) return;
      checking = true;
      void assertCurrent().catch(() => cancellation.abort()).finally(() => { checking = false; });
    }, req.team ? 5000 : 1000);
    try {
      if (req.team) {
        await assertCurrent();
        const eligible = await poolEligibleAccounts(req.team.root, await service.detectedAccounts([accountId]));
        const account = eligible.find(value => value.id === accountId && value.available && value.shareable !== false &&
          (value.expiresAt ?? Infinity) > Date.now() && value.models.some(model => model.id === responseRequest.model));
        if (!account) throw Error('Team model account unavailable');
        await assertCurrent();
        cancellation.signal.throwIfAborted();
        // Only the signed-in owner's encrypted viewer can use the personal
        // relay. Keep desktop broker and other team members on their own routes.
        const relay = accountId === 'local:claude' && req.team.personal
          ? await import('../services/provider/claude-phone-relay') : undefined;
        result = relay?.phoneMessages(responseRequest)
          ? await relay.relayPersonalClaude(responseRequest, cancellation.signal, assertCurrent)
          : await account.dispatch(responseRequest, cancellation.signal);
        await assertCurrent();
      } else {
        result = await service.dispatch(req.body,cancellation.signal,true);
      }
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
