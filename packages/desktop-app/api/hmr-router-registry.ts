import { createHandlerGeneration, type HandlerGenerationLease } from '@aglit-ai/runtime-api/node/server/handler-generation';
import type { RouterFactoryEntry } from './src/server';

type Handler = (request: any, response: any, next: any) => unknown;

/** A mounted request retains one immutable route snapshot across asynchronous
 * next() calls. New HTTP calls switch together; SSE/approval waits keep theirs. */
export class RouterHotSwapRegistry {
  private handlers = new Map<string, Handler>();
  private generations = createHandlerGeneration(this.handlers);
  private requests = new WeakMap<object, HandlerGenerationLease<Map<string, Handler>>>();
  private sources = new Map<string, Set<string>>();
  private sourceKey(source: string): string {
    const key = source.replace(/\\/g, '/');
    return process.platform === 'win32' ? key.toLowerCase() : key;
  }
  registerFactory(entry: RouterFactoryEntry) {
    const source = this.sourceKey(entry.sourceFile);
    const paths = this.sources.get(source) ?? new Set<string>();
    for (const mountedPath of [entry.path, ...(entry.aliases ?? [])]) paths.add(mountedPath);
    this.sources.set(source, paths);
  }
  pathsForSource(source: string): string[] {
    return [...(this.sources.get(this.sourceKey(source)) ?? [])];
  }
  acceptsSource(source: string): boolean { return this.pathsForSource(source).length > 0; }
  wrapRouter(path: string, router: Handler, _name: string) {
    this.swapRouters(new Map([[path, router]]));
    return (request: any, response: any, next: any) => {
      let lease = this.requests.get(request);
      if (!lease) {
        lease = this.generations.acquire();
        this.requests.set(request, lease);
        const selected = lease;
        const release = () => {
          response.removeListener('finish', release);
          response.removeListener('close', release);
          this.requests.delete(request);
          selected.release();
        };
        response.once('finish', release);
        response.once('close', release);
      }
      const handler = lease.value.get(path);
      return handler ? handler(request, response, next) : next();
    };
  }
  /** Called synchronously alongside canonical IPC registration publication. */
  swapRouters(replacements: ReadonlyMap<string, Handler>) {
    const next = new Map(this.handlers);
    for (const [path, handler] of replacements) next.set(path, handler);
    this.handlers = next;
    this.generations.activate(next);
  }
}
