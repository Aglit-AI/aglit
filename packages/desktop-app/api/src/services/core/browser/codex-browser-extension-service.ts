import type { NativeWindowId } from '@aglit-ai/types';

/** Target identity comes from native metadata or the registry's bounded native
 * capture receipt. Never parse IDs from model-authored code or accessibility text. */
export type NativeRecord = Record<string, unknown>;
export const nativeRecord = (value: unknown): NativeRecord =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as NativeRecord : {};
export const nativeString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;
export const nativeIcon = (value: unknown): string | undefined => {
  const icon = nativeString(value);
  if (!icon || icon.length > 128 * 1024) return undefined;
  if (/^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/]+={0,2}$/.test(icon)) return icon;
  try {
    const url = new URL(icon);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
};
export const nativeTabId = (value: unknown): string | undefined => {
  const text = typeof value === 'number' ? String(value) : nativeString(value);
  return text && /^[1-9]\d{0,15}$/.test(text) && Number.isSafeInteger(Number(text))
    ? text : undefined;
};
const samePageUrl = (left: string | undefined, right: string): boolean => {
  if (!left) return false;
  try { return new URL(left).href === new URL(right).href; } catch { return left === right; }
};

interface NativeTargetMetadata {
  key: string;
  streamId: string;
  appId: string;
  appName: string;
  windowName: string;
  url?: string;
  browserId?: string;
  extensionInstanceId?: string;
  /** Original exact-tab metadata, never fetched from a guessed page URL. */
  faviconUrl?: string;
  /** Backend-resolved application icon; distinct from a site's favicon. */
  appIcon?: string;
  /** Chrome has an exact-tab platform focus adapter; other native families do not. */
  canFocus: boolean;
}

export type NativeAppTarget = NativeTargetMetadata & {
  streamType: 'app'; windowId: NativeWindowId; tabId?: never;
  nativeWindowIdentity: true;
};
export type NativeBrowserTarget = NativeTargetMetadata & {
  streamType: 'browser'; windowId: string; tabId: string; nativeWindowIdentity?: never;
};
export type CodexNativeTarget = NativeAppTarget | NativeBrowserTarget;
export type ObservedNativeTarget = CodexNativeTarget | (NativeTargetMetadata & {
  streamType: 'app'; windowId?: never; tabId?: never;
  nativeWindowIdentity?: never; canFocus: false;
});

export interface CodexNativeObservation {
  targets: ObservedNativeTarget[];
  frameTarget?: ObservedNativeTarget;
  image?: { data: string; mimeType: string };
  /** Present only when native metadata explicitly reports its owned open-tab inventory. */
  openTargetKeys?: string[];
  inventoryScope?: string;
  diagnostic?: string;
}

export class CodexBrowserExtensionService {
  observe(result: NativeRecord, known: CodexNativeTarget[], capturedTabId?: string): CodexNativeObservation | null {
    const meta = nativeRecord(result._meta);
    const surface = nativeRecord(meta['codex/toolSurface']);
    if (surface.kind !== 'browserUse') return null;
    const family = nativeString(surface.browserFamily);
    const browserId = nativeString(surface.browserId);
    const instance = nativeString(surface.extensionInstanceId);
    if (!browserId || (family !== 'chrome' && family !== 'edge')) {
      return { targets: [], diagnostic: 'Unsupported or missing native browser identity.' };
    }
    const scope = `${family}:${browserId}`;
    const target = (id: string, info: NativeRecord): CodexNativeTarget => ({
      key: `${scope}:${id}`, streamId: id, streamType: 'browser',
      appId: family === 'chrome' ? 'com.google.Chrome' : 'com.microsoft.edgemac',
      appName: family === 'chrome' ? 'Google Chrome' : 'Microsoft Edge',
      // This is a tab target, never a fabricated native OS window ID.
      windowId: id, windowName: nativeString(info.title) ?? nativeString(info.url) ?? 'Browser tab',
      tabId: id, url: nativeString(info.url), browserId,
      faviconUrl: nativeIcon(info.faviconUrl),
      extensionInstanceId: instance, canFocus: family === 'chrome',
    });
    const targets: CodexNativeTarget[] = [];
    const tabs = Array.isArray(surface.openTabs) ? surface.openTabs.slice(0, 128) : [];
    for (const entry of tabs) {
      const info = nativeRecord(entry); const id = nativeTabId(info.id);
      if (id) targets.push(target(id, info));
    }
    const screenshot = nativeRecord(surface.screenshot);
    const explicitId = nativeTabId(screenshot.tabId) ?? nativeTabId(capturedTabId);
    // Native toolSurface URLs can be sanitized to an origin (even dropping a local
    // port). browser_use.url retains the observed full URL and must win for binding.
    const pageUrl = nativeString(nativeRecord(meta.browser_use).url) ?? nativeString(screenshot.pageUrl);
    let frameTarget = explicitId ? targets.find(t => t.tabId === explicitId) : undefined;
    if (!frameTarget && explicitId) {
      frameTarget = known.find(t => t.key === `${scope}:${explicitId}`);
    }
    // The screenshot carries an explicit native tab identity, so it can introduce that target.
    if (!frameTarget && explicitId) frameTarget = target(explicitId, { url: pageUrl });
    if (frameTarget && pageUrl) frameTarget = { ...frameTarget, url: pageUrl,
      ...(!targets.some(target => target.key === frameTarget!.key) && !samePageUrl(frameTarget.url, pageUrl)
        ? { faviconUrl: undefined } : {}) };
    if (!frameTarget && pageUrl) {
      const candidates = new Map([...known.filter(t => t.browserId === browserId &&
        t.appId === (family === 'chrome' ? 'com.google.Chrome' : 'com.microsoft.edgemac')), ...targets]
        .filter(t => samePageUrl(t.url, pageUrl)).map(t => [t.key, t]));
      // A unique observed URL is sufficient for native screenshot-only calls. Never use last-active.
      if (candidates.size === 1) frameTarget = [...candidates.values()][0];
    }
    if (frameTarget) {
      if (pageUrl) frameTarget = { ...frameTarget, url: pageUrl };
      const index = targets.findIndex(t => t.key === frameTarget!.key);
      if (index >= 0) targets[index] = frameTarget;
      else targets.push(frameTarget);
    }
    let image: CodexNativeObservation['image'];
    const dataUrl = nativeString(screenshot.url);
    const match = dataUrl?.match(/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/);
    if (match) image = { mimeType: match[1], data: match[2] };
    if (!image && Array.isArray(result.content)) {
      const images = result.content.map(nativeRecord).filter(c => c.type === 'image');
      // Multiple images have no per-image target binding; refuse to guess their association.
      if (images.length === 1 && typeof images[0].data === 'string') {
        image = { data: images[0].data, mimeType: String(images[0].mimeType) };
      }
    }
    const ids = Array.isArray(surface.openTabIds) ? surface.openTabIds : undefined;
    const openTargetKeys = ids?.map(nativeTabId);
    return {
      targets, frameTarget, image,
      ...(openTargetKeys && openTargetKeys.every(Boolean) ? {
        openTargetKeys: openTargetKeys.map(id => `${scope}:${id}`), inventoryScope: scope,
      } : {}),
      ...(image && !frameTarget ? { diagnostic: 'Screenshot has no unambiguous owned tab binding.' } : {}),
    };
  }
}
