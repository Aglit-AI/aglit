import { grokVoiceAccess } from '@aglit-ai/runtime-api/node/providers/voice-bridge/voice-access';
import { createHash } from 'node:crypto';
import type { RegisteredEndpoint } from '@aglit-ai/types';
import type { LocalModelConnection } from '@aglit-ai/runtime-api/node/providers/model-connection-service';

/** Saved custom endpoints stay private to their original host. Only model
 * metadata and the encrypted response stream leave it, never URL/headers. */
export async function customModelConnections(deps: {
  assertOwner(): Promise<unknown>;
  ownerEmail?: string;
  ownerId?: string;
  connectionIds?: readonly string[];
  readEndpoints(): Promise<RegisteredEndpoint[]>;
}): Promise<LocalModelConnection[]> {
  await deps.assertOwner();
  const endpoints = await deps.readEndpoints();
  if (!Array.isArray(endpoints)) throw Error('Custom endpoint registry unavailable');
  return Promise.all(endpoints.filter(endpoint => endpoint.id !== 'aglit-model-proxy' && endpoint.capabilities.includes('chat') &&
    (!deps.connectionIds || deps.connectionIds.includes('local:custom:'+endpoint.id))).map(async (endpoint): Promise<LocalModelConnection> => {
    if (!/^[A-Za-z0-9._-]{1,140}$/.test(endpoint.id)) throw Error('Invalid saved endpoint');
    const url = new URL(endpoint.endpointUrl);
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error('Invalid saved endpoint URL');
    url.pathname = url.pathname.replace(/\/+$/,'').replace(/\/v1$/,'')+'/v1/responses';
    const signature = createHash('sha256').update(JSON.stringify(endpoint)).digest('hex');
    const models = endpoint.models?.chat ?? [];
    if (new Set(models.map(model => model.id)).size !== models.length) throw Error('Invalid saved endpoint models');
    const live = async () => {
      await deps.assertOwner();
      const current = (await deps.readEndpoints()).find(value => value.id === endpoint.id);
      if (!current || createHash('sha256').update(JSON.stringify(current)).digest('hex') !== signature) throw Error('Custom endpoint changed');
    };
    const hasKey=Boolean(endpoint.headers?.some(header => header.isSecret || /^(authorization|x-api-key|api-key)$/i.test(header.name)));
    const provider=hasKey&&url.origin==='https://api.openai.com'?'codex':hasKey&&url.origin==='https://api.x.ai'?'grok':'custom';
    const authorization=endpoint.headers?.find(header=>header.name.toLowerCase()==='authorization')?.value;
    const keyProvider = url.origin === 'https://api.x.ai' ? 'xai' : url.origin === 'https://api.openai.com' ? 'openai' : undefined;
    const portable = keyProvider && url.pathname === '/v1/responses' && endpoint.headers?.length === 1 && authorization?.startsWith('Bearer ');
    const credential = portable && deps.ownerId ? {
      ownerId:deps.ownerId, accountId:'local:custom:'+endpoint.id, provider:keyProvider!, baseUrl:url.origin+'/v1',
      apiKey:authorization!.slice(7), models:models.map(model=>({id:model.id,gatewayModel:model.id})),
    } : undefined;
    const nativeVoice = credential?.provider === 'xai' ? await grokVoiceAccess(credential,signature) : false;
    await live();
    return { id:'local:custom:'+endpoint.id, name:endpoint.name, kind:'local', native_voice:nativeVoice,
      ...(credential?{async readCredential(model:string){await live();if(!models.some(value=>value.id===model))throw Error('Custom endpoint model unavailable');return credential;}}:{}),
      ...(hasKey?{credentialInfo:{email:deps.ownerEmail??null,location:'system-settings:providerSettings.customEndpoints/'+endpoint.id+'/headers',kind:'api_key' as const}}:{}),
      available:endpoint.isHealthy !== false && models.length > 0,
      models:models.map(model => ({ id:model.id, name:model.displayName ?? model.id, provider, transport:'private-endpoint' })),
      async dispatch(body, signal) {
        await live(); if (!models.some(model => model.id === body.model) || signal.aborted) throw Error('Custom endpoint model unavailable');
        const lifetime = new AbortController(), abort = () => lifetime.abort();
        signal.addEventListener('abort',abort,{once:true});
        const timer = setInterval(() => { void live().catch(abort); },1000);
        const headers = new Headers();
        for (const header of endpoint.headers ?? []) headers.set(header.name,header.value);
        headers.set('content-type','application/json'); headers.set('accept',body.stream ? 'text/event-stream' : 'application/json');
        const release = async () => { clearInterval(timer); signal.removeEventListener('abort',abort); lifetime.abort(); };
        try {
          const response = await fetch(url,{method:'POST',redirect:'error',headers,body:JSON.stringify(body),signal:AbortSignal.any([lifetime.signal,signal,AbortSignal.timeout(300000)])});
          await live();
          return {response,release:async()=>{await response.body?.cancel().catch(()=>undefined);await release()}};
        } catch(error) { await release(); throw error; }
      },
    };
  }));
}
