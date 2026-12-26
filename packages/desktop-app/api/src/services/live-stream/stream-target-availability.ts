import { randomUUID } from 'crypto';
import { container } from 'tsyringe';
import type { LiveStream } from '@aglit-ai/types';
import { parseNativeWindowReference } from '@aglit-ai/types';
import { readRegisteredBrowserConnection } from '../../utils/browser-extension-runtime';

// Shared across session fetches. Read metadata only; never claim, focus or capture a target.
const CACHE_MS = 5000;
const inventories = new Map<string, { expires: number; value: Promise<Set<string> | undefined> }>();
function cachedInventory(key: string, read: () => Promise<Set<string>>): Promise<Set<string> | undefined> {
  const existing = inventories.get(key);
  if (existing && existing.expires > Date.now()) return existing.value;
  if (inventories.size >= 128) inventories.delete(inventories.keys().next().value!);
  const entry = { expires: Infinity, value: Promise.resolve<Set<string> | undefined>(undefined) };
  entry.value = read().catch(() => undefined).finally(() => { entry.expires = Date.now() + CACHE_MS; });
  inventories.set(key, entry);
  return entry.value;
}

async function browserTabs(): Promise<Set<string>> {
  // A tab inventory is a passive status check. Use the shared verifier so
  // Windows runs its browser and transport checks off the chat event loop.
  const connection = await readRegisteredBrowserConnection();
  const { OpenBrowserUseClient } = await import('open-browser-use-sdk');
  const id = randomUUID();
  const client = new OpenBrowserUseClient({ socketPath: connection.socketPath, sessionId: id, turnId: id, timeoutMs: 2000 });
  try {
    await client.request('aglit.authenticate', { token: connection.token });
    const info = await client.request('getInfo') as { metadata?: { extensionId?: string }; version?: string };
    if (info.metadata?.extensionId !== connection.extensionId)
      throw new Error('Native browser identity changed.');
    const result = await client.request('getUserTabs') as unknown;
    const tabs = Array.isArray(result) ? result : (result as { tabs?: unknown[] })?.tabs;
    if (!Array.isArray(tabs) || tabs.some(tab => !Number.isSafeInteger(Number((tab as { id?: unknown }).id))))
      throw new Error('Invalid native tab inventory.');
    return new Set(tabs.map(tab => String((tab as { id: unknown }).id)));
  } finally { client.close(); }
}

/** Undefined means the native transport could not establish availability. */
export async function readStreamTargetAvailability(stream: LiveStream | Record<string, unknown>): Promise<LiveStream['targetAvailability']> {
  if (stream.targetAvailability === 'unavailable') return 'unavailable';
  if (stream.type === 'browser' && stream.appId === 'com.google.Chrome' && typeof stream.tabId === 'string' && /^[1-9]\d*$/.test(stream.tabId)) {
    const tabs = await cachedInventory('chrome', browserTabs);
    return tabs ? (tabs.has(stream.tabId) ? 'available' : 'unavailable') : undefined;
  }
  const nativeWindowId = parseNativeWindowReference(stream.windowId);
  const appId = stream.appId;
  if (stream.type === 'app' && nativeWindowId && typeof appId === 'string') {
    const windows = await cachedInventory(`app:${appId}`, async () => {
      const { DesktopService } = await import('../core/desktop-automation-service');
      return new Set((await container.resolve(DesktopService).getWindows(appId)).map(window => String(window.id)));
    });
    return windows ? (windows.has(nativeWindowId) ? 'available' : 'unavailable') : undefined;
  }
  if (stream.type === 'desktop' && stream.status === 'running') return 'available';
  return undefined;
}
