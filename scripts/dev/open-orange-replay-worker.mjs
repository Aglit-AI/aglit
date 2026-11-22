// Copied beside the compiled Worker only in the disposable replay directory.
import app from './artifact.mjs';
export * from './artifact.mjs';

function observe(target, onCall) {
  return new Proxy(target, {
    get(object, key) {
      const method = Reflect.get(object, key, object);
      if (typeof method !== 'function') return method;
      return (...args) => onCall(key, args, () => Reflect.apply(method, object, args));
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    if (request.headers.get('authorization') !== 'Bearer ' + env.REPLAY_KEY) return new Response(null, {status: 403});
    const {path, seed, session, sid, expiresAt, accountId} = await request.json();
    if (seed) {
      await env.USER_REGISTRY.put('user:' + seed.id, JSON.stringify(seed));
      await env.EMAIL_TO_USER_ID.put(seed.email, seed.id);
      if (env.REPLAY_BINDINGS.durableObjects.SESSION_AUTHORITY) {
        const passkeys = env.PASSKEY_STATE;
        const response = await passkeys.get(passkeys.idFromName(accountId)).fetch('https://passkeys.internal/session', {
          method: 'POST', headers: {'content-type':'application/json','x-aglit-passkey-account':accountId},
          body: JSON.stringify({sessionId:sid, expiresAt}),
        });
        if (!response.ok) throw Error('Could not initialize the disposable session.');
      }
      return new Response(null, {status: 204});
    }
    const counts = {workerRequests: 1};
    const add = (name, count = 1) => { counts[name] = (counts[name] ?? 0) + count; };
    const {REPLAY_KEY, REPLAY_BINDINGS: manifest, ...bindings} = env;
    for (const name of manifest.kv) {
      bindings[name] = observe(env[name], (method, args, invoke) => {
        const metric = {get:'kvReads', getWithMetadata:'kvReads', put:'kvWrites', delete:'kvDeletes', list:'kvLists'}[method];
        if (metric) add(metric, Array.isArray(args[0]) ? args[0].length : 1);
        return invoke();
      });
    }
    for (const name of manifest.r2) {
      const meterBucket = (method, args, invoke) => {
        if (['head','get'].includes(method)) add('r2ClassB');
        if (['put','list','createMultipartUpload','uploadPart','complete'].includes(method)) add('r2ClassA');
        const result = invoke();
        if (method === 'resumeMultipartUpload') return observe(result, meterBucket);
        if (method === 'createMultipartUpload') return Promise.resolve(result).then(upload => observe(upload, meterBucket));
        return result;
      };
      bindings[name] = observe(env[name], meterBucket);
    }
    for (const name of Object.keys(manifest.durableObjects)) {
      bindings[name] = observe(env[name], (method, args, invoke) => {
        const result = invoke();
        if (!['get','getByName'].includes(method)) return result;
        return observe(result, (call, params, run) => {
          if (call === 'fetch') add('durableObjectFetches');
          return run();
        });
      });
    }
    const headers = session ? {'x-aglit-public-chat-session': session} : {};
    const response = await app.fetch(new Request(new URL(path, bindings.AGLIT_APP_ORIGIN), {headers}), bindings, ctx);
    await response.arrayBuffer(); // Finish the small read-only response before sampling counters.
    return Response.json({status:response.status, counts});
  },
};
