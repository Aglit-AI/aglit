import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FileStorageManager } from '../core/file-storage-manager';
import { mountCustomerModelCatalog } from './customer-model-catalog';
import { userModelConnections, currentModelOwner } from './user-model-connections';
import { validateNativeModelResponse } from '../../routers/model-connections-router';

const state = globalThis as typeof globalThis & { __aglitPrepareUserModelConnections?: () => Promise<void>; __aglitUserModelBrokerV1?: { ownerId: string; sessionId: string; close(): Promise<void> } };
export const hasUserModelConnectionBroker = () => Boolean(state.__aglitUserModelBrokerV1);
/** Installed by native composition; request headers and environment claims cannot create it. */
export function registerUserModelConnectionPreparation(prepare: () => Promise<void>) {
  state.__aglitPrepareUserModelConnections = prepare;
}
export async function prepareSelectedUserModelConnection(storage: FileStorageManager) {
  if (state.__aglitPrepareUserModelConnections) {
    await state.__aglitPrepareUserModelConnections();
    await prepareUserModelConnectionBroker(storage);
  }
}
export async function resolveUserModelConnectionId(storage: FileStorageManager, provider: string, useModelProxy: boolean, endpointId?: string) {
  const snapshot = await (await userModelConnections(storage)).snapshot();
  if (useModelProxy) {
    if (!snapshot.proxying_enabled || snapshot.selection.status !== 'selected') throw Error('Configure model proxying in user settings');
    return snapshot.selection.connection_id!;
  }
  const candidates = snapshot.connections.filter(value => value.kind === 'local' && value.available &&
    !value.id.startsWith('local:pool:') && (!endpointId || value.id === 'local:custom:'+endpointId) &&
    value.models.some(model => model.provider === provider));
  if (candidates.length !== 1) throw Error('Choose one connected '+provider+' account in user settings');
  return candidates[0].id;
}
/** Native-only composition. The private token is never returned by control/HTTP.
 * Codex sees the existing Aglit Responses provider; remote hops remain E2E. */
export async function prepareUserModelConnectionBroker(storage: FileStorageManager) {
  const owner = await currentModelOwner(storage);
  if (state.__aglitUserModelBrokerV1?.ownerId === owner.ownerId && state.__aglitUserModelBrokerV1.sessionId === owner.sessionId) return;
  await state.__aglitUserModelBrokerV1?.close();
  const lifetime = new AbortController(), token = randomBytes(32).toString('hex');
  const assertOwner = async () => { const current = await currentModelOwner(storage);
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId) throw Error('Model account changed'); };
  const service = await userModelConnections(storage);
  const server = createServer(async(req,res) => {
    const credential = req.headers.authorization;
    if (typeof credential !== 'string' || credential.length !== token.length+7 ||
        !timingSafeEqual(Buffer.from(credential),Buffer.from('Bearer '+token))) { res.writeHead(401);res.end();return; }
    const caller = new AbortController(), stop = () => caller.abort();
    res.once('close',stop); lifetime.signal.addEventListener('abort',stop,{once:true});
    let result: Awaited<ReturnType<typeof service.dispatch>> | undefined;
    const timer = setInterval(()=>{void assertOwner().catch(stop)},1000);
    try {
      await assertOwner();
      const url = new URL(req.url ?? '/','http://127.0.0.1');
      const connectionId = req.headers['x-aglit-model-connection-id'];
      if (connectionId !== undefined && (typeof connectionId !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(connectionId))) throw Error('Invalid model connection');
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        const snapshot = await service.snapshot();
        if (!connectionId && snapshot.selection.status !== 'selected') { res.writeHead(409);res.end(JSON.stringify({error:snapshot.selection.status}));return; }
        const selected = snapshot.connections.find(value=>value.id===(connectionId ?? snapshot.selection.connection_id));
        if (!selected?.available) throw Error('Selected model connection unavailable');
        res.setHeader('content-type','application/json');res.end(JSON.stringify({object:'list',default_model:selected.models[0]?.id??null,
          data:selected.models.map(model=>({...model,object:'model',owned_by:model.provider}))}));return;
      }
      if (req.method !== 'POST' || url.pathname !== '/v1/responses' || url.search) { res.writeHead(404);res.end();return; }
      const chunks: Buffer[]=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>4*1048576)throw Error('Model request too large');chunks.push(chunk)}
      const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));validateNativeModelResponse(body);
      result=await service.dispatch({...body,...(connectionId ? {connection_id:connectionId} : {})},caller.signal);
      res.writeHead(result.response.status,{'content-type':result.response.headers.get('content-type')??'application/json'});
      if(!result.response.body)throw Error('Model response missing');
      for await(const bytes of result.response.body as any){if(!res.write(bytes))await new Promise<void>((resolve,reject)=>{
        const done=()=>{res.off('drain',drain);res.off('close',close)},drain=()=>{done();resolve()},close=()=>{done();reject(Error('Closed'))};res.once('drain',drain);res.once('close',close);
      })}res.end();
    }catch{if(!res.headersSent){res.writeHead(503,{'content-type':'application/json'});res.end(JSON.stringify({error:'Model connection unavailable'}))}else res.destroy()}
    finally{clearInterval(timer);caller.abort();res.off('close',stop);lifetime.signal.removeEventListener('abort',stop);await result?.release()}
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  const address=server.address();if(!address||typeof address==='string')throw Error('Model broker unavailable');
  const baseUrl=`http://127.0.0.1:${address.port}/v1`;
  let unmount: (()=>void)|undefined;
  const broker={ownerId:owner.ownerId,sessionId:owner.sessionId,async close(){lifetime.abort();unmount?.();
    if(state.__aglitUserModelBrokerV1===broker)delete state.__aglitUserModelBrokerV1;
    if(process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL===baseUrl){delete process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL;delete process.env.AGLIT_PROXY_DUMMY_TOKEN;}
    server.closeAllConnections();if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
  }};
  try {
    unmount=mountCustomerModelCatalog({environment:()=>({AGLIT_LOCAL_MODEL_PROXY_BASE_URL:baseUrl,AGLIT_PROXY_DUMMY_TOKEN:token}),signal:lifetime.signal,assertOwner});
    process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL=baseUrl;process.env.AGLIT_PROXY_DUMMY_TOKEN=token;state.__aglitUserModelBrokerV1=broker;
  } catch(error){await broker.close();throw error}
}
