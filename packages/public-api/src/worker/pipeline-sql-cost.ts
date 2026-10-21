import { AsyncLocalStorage } from 'node:async_hooks';
import type { DurableObjectState } from '@cloudflare/workers-types';

type Counts = Pick<ReturnType<DurableObjectState['storage']['sql']['exec']>, 'rowsRead' | 'rowsWritten'>;
type Scope = { entries: { query: string; cursor: Counts }[]; omitted: number; closed: boolean };
const scopes = new AsyncLocalStorage<Scope>();
const operations = new Set(['snapshot', 'runner', 'build-runner', 'command', 'control', 'alarm']);
const actions = new Set(['source', 'cd-cursor', 'cd-report', 'observe', 'claim', 'claim-build',
  'claim-resource-inspection', 'heartbeat', 'authorize', 'complete', 'maintenance-pending',
  'maintenance-observe', 'feature-pending', 'feature-claim', 'feature-attempt', 'feature-observe',
  'feature-block', 'host-feature-pending', 'host-feature-claim', 'host-feature-observe',
  'host-feature-block', 'retention-candidates', 'retention-authorize', 'retention-inputs', 'listener-prepare',
  'listener-attempt', 'listener-status', 'listener-ready']);

/** Static SQL fingerprint only: never log bindings, result rows, IDs or request data. */
function fingerprint(query: string): string {
  let hash = 2166136261;
  for (let i = 0; i < query.length; i++) hash = Math.imul(hash ^ query.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Preserve native cursors and storage semantics; collect numeric cost after consumption. */
export function pipelineSqlCost(ctx: DurableObjectState) {
  const nativeSql = ctx.storage.sql;
  const sql = new Proxy(nativeSql, { get(target, key) {
    if (key === 'exec') return (query: string, ...bindings: unknown[]) => {
      const cursor = Reflect.apply(target.exec, target, [query, ...bindings]);
      const scope = scopes.getStore();
      if (scope && !scope.closed) {
        if (scope.entries.length < 512) scope.entries.push({ query, cursor });
        else scope.omitted++;
      }
      return cursor;
    };
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  const storage = new Proxy(ctx.storage, { get(target, key) {
    if (key === 'sql') return sql;
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  const measuredCtx = new Proxy(ctx, { get(target, key) {
    if (key === 'storage') return storage;
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  return { ctx: measuredCtx, async run<T>(payload: unknown, work: () => Promise<T>): Promise<T> {
    const scope: Scope = { entries: [], omitted: 0, closed: false };
    return scopes.run(scope, async () => {
      try { return await work(); } finally {
        scope.closed = true;
        try {
        const read = scope.entries.reduce((sum, entry) => sum + entry.cursor.rowsRead, 0);
        const written = scope.entries.reduce((sum, entry) => sum + entry.cursor.rowsWritten, 0);
        // Expensive operations are always emitted; cheap operations are sampled.
        if (read >= 2000 || scope.omitted || Math.random() < 1 / 128) {
          const value = payload as { operation?: string; body?: { action?: string } } | null;
          const operation = operations.has(value?.operation ?? '') ? value!.operation : 'other';
          const action = actions.has(value?.body?.action ?? '') ? value!.body!.action : 'other';
          const groups = new Map<string, { query: string; calls: number; read: number; written: number }>();
          for (const entry of scope.entries) {
            const key = fingerprint(entry.query), group = groups.get(key) ?? { query: key, calls: 0, read: 0, written: 0 };
            group.calls++; group.read += entry.cursor.rowsRead; group.written += entry.cursor.rowsWritten;
            groups.set(key, group);
          }
          console.log('[PipelineSqlCost]', JSON.stringify({ operation, action, read, written,
            calls: scope.entries.length, omitted: scope.omitted,
            top: [...groups.values()].sort((a, b) => b.read - a.read).slice(0, 3) }));
        }
        } catch { /* Diagnostics must never change a runner result or lease outcome. */ }
        finally { scope.entries.length = 0; }
      }
    });
  } };
}
