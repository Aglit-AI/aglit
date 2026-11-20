import { PathManager } from '../../utils/path-manager';
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FileStorageManager } from '../core/file-storage-manager';
import { mountCustomerModelCatalog } from './customer-model-catalog';
import { userModelConnections, currentModelOwner } from './user-model-connections';
import { selectedConsumerVoiceConnection } from './consumer-voice-connections';
import { validateNativeModelResponse } from '../../routers/model-connections-router';
import { createModelConnectionRealtimeBroker } from './model-connection-realtime-broker';
import { hasSourceDevelopmentModelCatalog } from '../../../source-development-model-catalog';
import { MODEL_REQUEST_MAX_BYTES } from '@aglit-ai/runtime-api/node/providers/model-request-limits';

const state = globalThis as typeof globalThis & { __aglitPrepareUserModelConnections?: () => Promise<void>; __aglitUserModelBrokerPreparationV1?: Promise<void>; __aglitUserModelBrokerV1?: { ownerId: string; sessionId: string; close(): Promise<void> } };
export const hasUserModelConnectionBroker = () => Boolean(state.__aglitUserModelBrokerV1);
/** Installed by native composition; request headers and environment claims cannot create it. */
export function registerUserModelConnectionPreparation(prepare: () => Promise<void>) {
  state.__aglitPrepareUserModelConnections = prepare;
}
export async function prepareSelectedUserModelConnection(storage: FileStorageManager) {
  // The verified private source entry already owns its loopback catalog binding.
  if (hasSourceDevelopmentModelCatalog()) return;
  if (state.__aglitPrepareUserModelConnections) {
    await state.__aglitPrepareUserModelConnections();
    await prepareUserModelConnectionBroker(storage);
  }
}
export async function resolveUserModelConnectionId(storage: FileStorageManager, provider: string, useModelProxy: boolean, endpointId?: string) {
  return (await resolveUserModelConnection(storage, provider, useModelProxy, endpointId)).id;
}

export async function resolveUserModelConnection(storage: FileStorageManager, provider: string, useModelProxy: boolean, endpointId?: string, configuredModel?: string) {
  const service = await userModelConnections(storage);
  if (!useModelProxy) return service.directConnection(provider, configuredModel);
  const connectionId = endpointId && !/^(?:local|remote|account):/.test(endpointId) ? 'local:custom:' + endpointId : endpointId;
  const snapshot = await service.snapshot(configuredModel, { connectionId, provider, configuredCodexModel: provider === 'codex' && Boolean(configuredModel) });
  // Explicit proxy endpoints and pools remain fail-closed; no direct-account fallback.
  const candidates = snapshot.connections.filter(value => value.available && value.models.some(model =>
    model.provider === provider && (!configuredModel || model.id === configuredModel)));
  if (endpointId) {
    const selected = candidates.find(value => value.id === endpointId || value.id === 'local:custom:'+endpointId || value.connection_ids?.includes(endpointId));
    if (!selected) throw Error('Selected model account is unavailable');
    return selected;
  }
  const preferred = candidates.find(value => value.id === snapshot.preferred_connection_id);
  if (snapshot.preferred_connection_id && !preferred) throw Error('Preferred model account is unavailable for this provider');
  const selected = preferred ?? candidates.find(value => value.id === snapshot.selection.connection_id) ?? candidates[0];
  if (!selected) throw Error('Connect a '+provider+' account to use its models');
  return selected;
}
/** Native-only composition. The private token is never returned by control/HTTP.
 * Codex sees the existing Aglit Responses provider; remote hops remain E2E. */
export async function prepareUserModelConnectionBroker(storage: FileStorageManager) {
  // Native control and chat admission can arrive together. Serialize replacement
  // of the one process-wide binding, then resolve each caller's current owner.
  const previous = state.__aglitUserModelBrokerPreparationV1;
  const preparation = (previous ?? Promise.resolve()).catch(() => undefined)
    .then(() => prepareUserModelConnectionBrokerNow(storage));
  state.__aglitUserModelBrokerPreparationV1 = preparation;
  try { await preparation; }
  finally { if (state.__aglitUserModelBrokerPreparationV1 === preparation) delete state.__aglitUserModelBrokerPreparationV1; }
}
async function prepareUserModelConnectionBrokerNow(storage: FileStorageManager) {
  const owner = await currentModelOwner(storage);
  if (state.__aglitUserModelBrokerV1?.ownerId === owner.ownerId && state.__aglitUserModelBrokerV1.sessionId === owner.sessionId) return;
  await state.__aglitUserModelBrokerV1?.close();
  const lifetime = new AbortController(), token = randomBytes(32).toString('hex');
  const assertOwner = async () => { const current = await currentModelOwner(storage);
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId) throw Error('Model account changed'); };
  const service = await userModelConnections(storage);
  const authenticated = (req: import('node:http').IncomingMessage) => {
    const credential = req.headers.authorization;
    if (typeof credential !== 'string') return false;
    const supplied = Buffer.from(credential), expected = Buffer.from('Bearer ' + token);
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  };
  const realtime = createModelConnectionRealtimeBroker({ signal: lifetime.signal, authenticate: authenticated,
    nodeExecutable: PathManager.getNodeExecutablePath(),
    account: async (req, connectionId) => {
      await assertOwner();
      const id = req.headers['x-aglit-model-connection-id'];
      if (id !== undefined && (typeof id !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(id) ||
          connectionId && id !== connectionId)) throw Error('Original model connection required');
      // This header attributes the harness's text account. A saved consumer
      // voice account is selected independently and used only for realtime.
      const voiceConnectionId = await selectedConsumerVoiceConnection(storage, owner);
      return service.acquireNativeVoiceAccount(voiceConnectionId ?? connectionId ?? id);
    },
  });
  const server = createServer(async(req,res) => {
    if (!authenticated(req)) { res.writeHead(401);res.end();return; }
    if (await realtime.handle(req, res)) return;
    const caller = new AbortController(), stop = () => caller.abort();
    res.once('close',stop); lifetime.signal.addEventListener('abort',stop,{once:true});
    let result: Awaited<ReturnType<typeof service.dispatch>> | undefined;
    const timer = setInterval(()=>{void assertOwner().catch(stop)},1000);
    try {
      await assertOwner();
      const url = new URL(req.url ?? '/','http://127.0.0.1');
      const routed = /^\/connections\/([^/]+)\/v1\/(models|responses)$/.exec(url.pathname);
      const routedId = routed ? decodeURIComponent(routed[1]) : undefined;
      const headerId = req.headers['x-aglit-model-connection-id'];
      if (routedId && headerId !== undefined && headerId !== routedId) throw Error('Conflicting model connection');
      const connectionId = routedId ?? headerId;
      const pathname = routed ? '/v1/' + routed[2] : url.pathname;
      if (connectionId !== undefined && (typeof connectionId !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(connectionId))) throw Error('Invalid model connection');
      if (req.method === 'GET' && pathname === '/v1/models') {
        const snapshot = await service.snapshot(undefined, { connectionId });
        if (!connectionId && snapshot.selection.status !== 'selected') { res.writeHead(409);res.end(JSON.stringify({error:snapshot.selection.status}));return; }
        const selected = snapshot.connections.find(value=>value.id===(connectionId ?? snapshot.selection.connection_id));
        if (!selected?.available) throw Error('Selected model connection unavailable');
        res.setHeader('content-type','application/json');res.end(JSON.stringify({object:'list',default_model:selected.models[0]?.id??null,
          data:selected.models.map(model=>({...model,object:'model',owned_by:model.provider}))}));return;
      }
      if (req.method !== 'POST' || pathname !== '/v1/responses' || url.search) { res.writeHead(404);res.end();return; }
      const chunks: Buffer[]=[];let size=0;
      for await(const chunk of req.iterator({destroyOnReturn:false})){size+=chunk.length;if(size>MODEL_REQUEST_MAX_BYTES)throw Object.assign(Error('Model request too large'),{code:'MODEL_REQUEST_TOO_LARGE'});chunks.push(chunk)}
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        validateNativeModelResponse(body);
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid model response request' }));
        return;
      }
      result=await service.dispatch({...body,...(connectionId ? {connection_id:connectionId} : {})},caller.signal);
      res.writeHead(result.response.status,{'content-type':result.response.headers.get('content-type')??'application/json'});
      if(!result.response.body)throw Error('Model response missing');
      for await(const bytes of result.response.body as any){if(!res.write(bytes))await new Promise<void>((resolve,reject)=>{
        const done=()=>{res.off('drain',drain);res.off('close',close)},drain=()=>{done();resolve()},close=()=>{done();reject(Error('Closed'))};res.once('drain',drain);res.once('close',close);
      })}res.end();
    } catch (error) {
      const requestTooLarge = (error as NodeJS.ErrnoException | null)?.code === 'MODEL_REQUEST_TOO_LARGE';
      const accountBusy = (error as NodeJS.ErrnoException | null)?.code === 'AGLIT_CODEX_REFRESH_BUSY';
      // An expired or missing Aglit account session is not transient. Answering 503
      // made Codex retry ~30 times and then stop silently; 401 ends the turn with a
      // visible sign-in error instead.
      const message = error instanceof Error ? error.message : '';
      const signInRequired = (error as { status?: number } | null)?.status === 401 ||
        /sign[- ]in (again|required)|session expired|origin or expiry mismatch/i.test(message);
      if (res.destroyed) return;
      console.error(res.headersSent ? '[ModelConnectionBroker] Response stream interrupted' : '[ModelConnectionBroker] Native response failed',
        error instanceof Error ? error.message : 'Unknown error');
      if (res.headersSent) {
        res.destroy();
      } else {
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (requestTooLarge) { headers.connection = 'close'; req.resume(); }
        if (accountBusy) headers['retry-after'] = '1';
        res.writeHead(requestTooLarge ? 413 : signInRequired ? 401 : 503, headers);
        res.end(JSON.stringify({
          error: requestTooLarge ? 'Model request exceeds the 32 MiB limit' : signInRequired ? 'Aglit account session expired. Sign in again to use your model accounts.'
            : accountBusy ? 'The Codex account is busy. Please retry.' : 'Model connection unavailable',
        }));
      }
    }
    finally{clearInterval(timer);caller.abort();res.off('close',stop);lifetime.signal.removeEventListener('abort',stop);await result?.release()}
  });
  server.on('upgrade', (req, socket, head) => {
    // Codex's OpenAI provider probes Responses WebSocket before using HTTP.
    // Return its explicit fallback status; native voice upgrades keep their own path.
    if (req.method === 'GET' && /^\/(?:connections\/[A-Za-z0-9._:%-]+\/)?v1\/responses$/.test(req.url ?? '') && authenticated(req)) {
      socket.on('error', () => {});
      socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    realtime.upgrade(req, socket, head);
  });
  try { await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)}); }
  catch (error) { realtime.close(); server.close(); throw error; }
  const address=server.address();if(!address||typeof address==='string')throw Error('Model broker unavailable');
  const baseUrl=`http://127.0.0.1:${address.port}/v1`;
  let unmount: (()=>void)|undefined;
  const broker={ownerId:owner.ownerId,sessionId:owner.sessionId,async close(){lifetime.abort();realtime.close();unmount?.();
    if(state.__aglitUserModelBrokerV1===broker)delete state.__aglitUserModelBrokerV1;
    if(process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL===baseUrl){delete process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL;delete process.env.AGLIT_PROXY_DUMMY_TOKEN;}
    server.closeAllConnections();if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
  }};
  try {
    await assertOwner();
    unmount=mountCustomerModelCatalog({environment:()=>({AGLIT_LOCAL_MODEL_PROXY_BASE_URL:baseUrl,AGLIT_PROXY_DUMMY_TOKEN:token}),signal:lifetime.signal,assertOwner});
    process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL=baseUrl;process.env.AGLIT_PROXY_DUMMY_TOKEN=token;state.__aglitUserModelBrokerV1=broker;
  } catch(error){await broker.close();throw error}
}
