import { createHash } from 'node:crypto';
import type { RegisteredEndpoint } from '@aglit-ai/types';
import type { LocalModelConnection } from '@aglit-ai/runtime-api/node/providers/model-connection-service';

/** Saved custom endpoints stay private to their original host. Only model
 * metadata and the encrypted response stream leave it, never URL/headers. */
export async function customModelConnections(deps: {
  assertOwner(): Promise<unknown>;
  readEndpoints(): Promise<RegisteredEndpoint[]>;
}): Promise<LocalModelConnection[]> {
  await deps.assertOwner();
  const endpoints = await deps.readEndpoints();
  if (!Array.isArray(endpoints) || endpoints.length > 32) throw Error('Custom endpoint registry unavailable');
  return endpoints.filter(endpoint => endpoint.id !== 'aglit-model-proxy' && endpoint.capabilities.includes('chat')).map((endpoint): LocalModelConnection => {
    if (!/^[A-Za-z0-9._-]{1,140}$/.test(endpoint.id)) throw Error('Invalid saved endpoint');
    const url = new URL(endpoint.endpointUrl);
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error('Invalid saved endpoint URL');
    url.pathname = url.pathname.replace(/\/+$/,'').replace(/\/v1$/,'')+'/v1/responses';
    const signature = createHash('sha256').update(JSON.stringify(endpoint)).digest('hex');
    const models = endpoint.models?.chat ?? [];
    if (models.length > 512 || new Set(models.map(model => model.id)).size !== models.length) throw Error('Invalid saved endpoint models');
    const live = async () => {
      await deps.assertOwner();
      const current = (await deps.readEndpoints()).find(value => value.id === endpoint.id);
      if (!current || createHash('sha256').update(JSON.stringify(current)).digest('hex') !== signature) throw Error('Custom endpoint changed');
    };
    return { id:'local:custom:'+endpoint.id, name:endpoint.name, kind:'local',
      available:endpoint.isHealthy !== false && models.length > 0,
      models:models.map(model => ({ id:model.id, name:model.displayName ?? model.id, provider:'custom', transport:'private-endpoint' })),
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
  });
}
