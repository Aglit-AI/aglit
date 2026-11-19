import { parseNativeWindowId, type NativeWindowId } from '@aglit-ai/types';
import { createHash } from 'crypto';
import { observeOpenAutomationCapture } from '../open-automation-evidence';
import {
  nativeRecord, nativeString, type NativeRecord, type CodexNativeObservation,
} from '../browser/codex-browser-extension-service';

export function resolveUniqueNativeAppWindow(appId: string, windows: Array<{
  id: number; appId: string; title: string; ownerName: string;
  bounds: { width: number; height: number };
}>, capturedWindowName?: string): { windowId: NativeWindowId; windowName: string } | null {
  const matching = windows.filter(window => window.appId === appId &&
    (!capturedWindowName || window.title === capturedWindowName) &&
    Number.isSafeInteger(window.id) && window.id > 0 &&
    window.bounds.width > 0 && window.bounds.height > 0);
  const distinct = new Map(matching.map(window => [window.id, window]));
  if (distinct.size !== 1) return null;
  const window = [...distinct.values()][0];
  const windowId = parseNativeWindowId(window.id);
  return windowId ? { windowId, windowName: window.title || window.ownerName } : null;
}

/** Mac selectors need a unique OS window; Windows receipts already identify
 * the exact native window and original frame. Ambiguous captures stay unbound. */
export class CodexCuaService {
  observe(result: NativeRecord): CodexNativeObservation | null {
    const open = observeOpenAutomationCapture(result);
    if (open) return open;
    const windows = this.observeWindowsCapture(result);
    if (windows) return windows;
    const surface = nativeRecord(nativeRecord(result._meta)['codex/toolSurface']);
    if (surface.kind !== 'computerUse') return null;
    const app = nativeRecord(surface.app);
    const appId = app.kind === 'appId' ? nativeString(app.appId) : undefined;
    if (!appId || !/^[a-zA-Z0-9_.-]{1,180}$/.test(appId)) {
      return { targets: [], diagnostic: 'Native CUA result has no supported app selector.' };
    }
    const target = {
      key: `cua:${appId}`, streamId: `codex-app-${appId}`, streamType: 'app' as const,
      appId, appName: nativeString(surface.appName) ?? appId,
      windowName: 'Native CUA app snapshot', canFocus: false as const,
    };
    const images = Array.isArray(result.content)
      ? result.content.map(nativeRecord).filter(c => c.type === 'image') : [];
    return {
      targets: [target], frameTarget: target,
      ...(images.length === 1 && typeof images[0].data === 'string' ? {
        image: { data: images[0].data, mimeType: String(images[0].mimeType) },
      } : {}),
      ...(images.length > 1 ? { diagnostic: 'Multiple CUA images lack individual target bindings.' } : {}),
    };
  }
  private observeWindowsCapture(result: NativeRecord): CodexNativeObservation | null {
    const value = nativeRecord(result._meta)['aglit/windowsNativeCapture'];
    if (value == null) return null;
    const receipt = nativeRecord(value), window = nativeRecord(receipt.window);
    const windowId = parseNativeWindowId(window.id);
    const invalid = (): CodexNativeObservation => ({ targets: [],
      diagnostic: 'Native Windows capture has no unique matching original frame.' });
    if (Object.keys(receipt).sort().join(',') !== 'mimeType,sha256,version,window' || receipt.version !== 1 ||
        Object.keys(window).some(key => !['id', 'app', 'title'].includes(key)) ||
        typeof window.id !== 'number' || !windowId ||
        typeof window.app !== 'string' || !window.app.trim() || window.app.length > 1024 ||
        /[\x00-\x1f\x7f]/.test(window.app) ||
        window.title !== undefined && (typeof window.title !== 'string' || window.title.length > 500) ||
        typeof receipt.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.sha256) ||
        !['image/png', 'image/jpeg'].includes(String(receipt.mimeType))) return invalid();
    const images = Array.isArray(result.content)
      ? result.content.map(nativeRecord).filter(item => item.type === 'image') : [];
    if (images.length !== 1 || typeof images[0].data !== 'string' || images[0].mimeType !== receipt.mimeType ||
        images[0].data.length > 14 * 1024 * 1024 || images[0].data.length % 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(images[0].data)) return invalid();
    const bytes = Buffer.from(images[0].data, 'base64');
    if (bytes.toString('base64') !== images[0].data ||
        createHash('sha256').update(bytes).digest('hex') !== receipt.sha256) return invalid();
    const target = {
      key: 'windows:' + window.app + ':' + window.id,
      streamId: 'codex-window-' + window.id, streamType: 'app' as const,
      appId: window.app, appName: window.app, windowId,
      windowName: typeof window.title === 'string' ? window.title : 'Windows app',
      nativeWindowIdentity: true as const, canFocus: false,
    };
    return { targets: [target], frameTarget: target,
      image: { data: images[0].data, mimeType: String(images[0].mimeType) } };
  }
}
