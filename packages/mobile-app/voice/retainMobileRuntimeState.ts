/** Keep existing native capabilities and write queues through compatible JS edits.
 * Production retains normal module lifetime; no state crosses an account boundary. */
export function retainMobileRuntimeState<T>(key: string, create: () => T): T {
  if (!__DEV__) return create();
  const runtime = globalThis as typeof globalThis & {
    __aglitMobileHotState?: Map<string, unknown>;
  };
  const states = runtime.__aglitMobileHotState ??= new Map<string, unknown>();
  if (!states.has(key)) states.set(key, create());
  return states.get(key) as T;
}
