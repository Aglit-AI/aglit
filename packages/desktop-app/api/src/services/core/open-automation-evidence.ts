import { parseNativeWindowId } from '@aglit-ai/types';
import { createHash } from 'crypto';
import { nativeRecord, type NativeRecord, type CodexNativeObservation, type ObservedNativeTarget } from './browser/codex-browser-extension-service';

/** Written only by the host executor after an actual native tool response.
 * This metadata is never accepted from evaluated JavaScript or tool arguments. */
export type OpenAutomationCapture = {
  version: 1;
  backend: 'open-computer-use' | 'open-browser-use';
  target: { appId: string; appName: string; windowName: string; windowId?: string; tabId?: string };
  mimeType: 'image/png' | 'image/jpeg';
  sha256: string;
};
/** Host-supplied attribution; never read from native JavaScript arguments. */
export type OpenAutomationActionContext = {
  parentExecutionId?: string;
  source?: 'user';
};
export type OpenAutomationNativeCall = {
  actionContext?: OpenAutomationActionContext;
  employeeId: string;
  sessionId: string;
  backend: 'open-computer-use' | 'open-browser-use';
  invocationId: string;
  callId: string;
  tool: string;
  toolReason?: string;
  arguments: Record<string, unknown>;
  result: NativeRecord;
  target?: OpenAutomationCapture['target'];
};
const bounded = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);

/** A frame is useful evidence only with the exact target and original bytes.
 * Missing native window IDs remain snapshot targets; never infer the frontmost window. */
export function observeOpenAutomationCapture(result: NativeRecord): CodexNativeObservation | null {
  const value = nativeRecord(result._meta)['aglit/openAutomationCapture'];
  if (value == null) return null;
  const invalid = (): CodexNativeObservation => ({ targets: [],
    diagnostic: 'Open automation capture has no verified matching original frame.' });
  const receipt = nativeRecord(value), target = nativeRecord(receipt.target);
  if (receipt.version !== 1 ||
      !['open-computer-use', 'open-browser-use'].includes(String(receipt.backend)) ||
      Object.keys(receipt).sort().join(',') !== 'backend,mimeType,sha256,target,version' ||
      Object.keys(target).some(key => !['appId', 'appName', 'windowName', 'windowId', 'tabId'].includes(key)) ||
      !bounded(target.appId, 1024) || !bounded(target.appName, 500) ||
      typeof target.windowName !== 'string' || target.windowName.length > 500 || /[\x00-\x1f\x7f]/.test(target.windowName) ||
      target.windowId !== undefined && (typeof target.windowId !== 'string' || !parseNativeWindowId(target.windowId)) ||
      target.tabId !== undefined && !bounded(target.tabId, 200) ||
      receipt.backend === 'open-browser-use' && !bounded(target.tabId, 200) ||
      receipt.backend === 'open-computer-use' && target.tabId !== undefined ||
      !['image/png', 'image/jpeg'].includes(String(receipt.mimeType)) ||
      typeof receipt.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.sha256)) return invalid();
  const images = Array.isArray(result.content) ? result.content.map(nativeRecord).filter(item => item.type === 'image') : [];
  if (images.length !== 1 || images[0].mimeType !== receipt.mimeType || typeof images[0].data !== 'string' ||
      images[0].data.length > 14 * 1024 * 1024 || images[0].data.length % 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(images[0].data)) return invalid();
  const bytes = Buffer.from(images[0].data, 'base64');
  if (bytes.length > 10 * 1024 * 1024 || bytes.toString('base64') !== images[0].data ||
      createHash('sha256').update(bytes).digest('hex') !== receipt.sha256) return invalid();
  const bound = bindOpenAutomationTarget(String(receipt.backend), target as OpenAutomationCapture['target']);
  return { targets: [bound], frameTarget: bound,
    image: { data: images[0].data, mimeType: String(images[0].mimeType) } };
}

/** Build the same stable stream identity for a brokered target and its later frames. */
export function bindOpenAutomationTarget(backend: string, target: OpenAutomationCapture['target']): ObservedNativeTarget {
  const identity = createHash('sha256').update(JSON.stringify([
    backend, target.appId, target.windowId ?? null, target.tabId ?? null,
    // Titles can change during navigation. Exact native IDs retain the live
    // target; snapshot-only desktop captures still need their original title.
    target.tabId || target.windowId ? null : target.windowName,
  ])).digest('hex').slice(0, 24);
  const base = {
    key: `open-automation:${identity}`, streamId: `open-automation-${identity}`,
    appId: target.appId, appName: target.appName, windowName: target.windowName,
  };
  if (target.tabId) {
    return { ...base, streamType: 'browser', tabId: target.tabId,
      windowId: target.windowId ?? target.tabId, canFocus: true };
  }
  const windowId = parseNativeWindowId(target.windowId);
  if (windowId) {
    return { ...base, streamType: 'app', windowId, nativeWindowIdentity: true, canFocus: false };
  }
  return { ...base, streamType: 'app', canFocus: false };
}
