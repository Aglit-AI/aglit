import type { MiddlewareHandler } from 'hono';
import type { KVNamespace } from '@cloudflare/workers-types';

const MINUTE_MS = 60_000;
const operations = new Map([
  ['get', 'read'],
  ['getWithMetadata', 'read'],
  ['put', 'write'],
  ['delete', 'delete'],
  ['list', 'list'],
]);

/** Meter local Worker KV calls below the request cache. Report only fixed binding and operation names. */
export function localKvUsageMiddleware(worker: string): MiddlewareHandler {
  const cachedBindings = new WeakMap<object, Map<string, KVNamespace>>();
  let startMs: number | undefined;
  const counts = new Map<string, number>();

  return async (c, next) => {
    if (c.env?.ENVIRONMENT !== 'staging' && c.env.ENVIRONMENT !== 'development') return next();
    const now = Date.now();
    if (startMs === undefined) startMs = now;
    if (now - startMs >= MINUTE_MS) {
      if (counts.size) {
        console.log('[LocalKvUsage]', JSON.stringify({ worker, startMs, endMs: now, operations: Object.fromEntries(counts) }));
        counts.clear();
      }
      startMs = now;
    }

    const env = { ...c.env };
    for (const [name, value] of Object.entries(env)) {
      const namespace = value as KVNamespace | undefined;
      if (!namespace || typeof namespace.getWithMetadata !== 'function') continue;
      let namespaces = cachedBindings.get(namespace);
      if (!namespaces) cachedBindings.set(namespace, namespaces = new Map());
      let wrapped = namespaces.get(name);
      if (!wrapped) {
        const methods = new Map<string, unknown>();
        wrapped = new Proxy(namespace, {
          get(target, property) {
            const original = Reflect.get(target, property, target);
            if (typeof original !== 'function') return original;
            if (typeof property !== 'string') return original.bind(target);
            if (methods.has(property)) return methods.get(property);
            const operation = operations.get(property);
            const label = name + '/' + operation;
            const method = operation ? (...args: unknown[]) => {
              const keys = operation === 'read' && Array.isArray(args[0]) ? args[0].length : 1;
              counts.set(label, (counts.get(label) ?? 0) + keys);
              return Reflect.apply(original, target, args);
            } : original.bind(target);
            methods.set(property, method);
            return method;
          },
        });
        namespaces.set(name, wrapped);
      }
      env[name] = wrapped;
    }
    c.env = env;
    return next();
  };
}
