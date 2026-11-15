import type { LocalModelConnection } from './model-connection-service';
// Native account capabilities survive separate Electron/API bundles in one process.
const root = globalThis as typeof globalThis & { __aglitLocalModelConnectionsV1?: Map<string, { ownerId: string; read(codexModel?: string): Promise<LocalModelConnection> }> };
const bindings = root.__aglitLocalModelConnectionsV1 ??= new Map();
export function mountLocalModelConnection(ownerId: string, id: string, read: (codexModel?: string) => Promise<LocalModelConnection>, signal: AbortSignal) {
  const entry = { ownerId, read }; if (bindings.has(id) || signal.aborted) throw Error('Model account binding unavailable');
  bindings.set(id, entry);
  const close = () => { if (bindings.get(id) === entry) bindings.delete(id); signal.removeEventListener('abort', close); };
  signal.addEventListener('abort', close, { once: true }); if (signal.aborted) close(); return close;
}
export async function readLocalModelConnections(ownerId: string, connectionIds?: readonly string[], codexModel?: string) {
  const result: LocalModelConnection[] = [];
  for (const [id, entry] of bindings) if (entry.ownerId === ownerId && (!connectionIds || connectionIds.includes(id))) {
    const value = await entry.read(codexModel);
    if (bindings.get(id) !== entry || value.id !== id || value.kind !== 'local') throw Error('Model account changed');
    result.push(value);
  }
  return result;
}
