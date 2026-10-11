import {
  nativeRecord, nativeString, type NativeRecord, type CodexNativeObservation,
} from '../browser/codex-browser-extension-service';

/** CUA currently supplies an app selector, not a native OS window ID.
 * Publish an app snapshot; never route window clicks with a made-up window ID. */
export class CodexCuaService {
  observe(result: NativeRecord): CodexNativeObservation | null {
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
      windowId: `codex-app-${appId}`, windowName: 'Native CUA app snapshot', canFocus: false,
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
}
