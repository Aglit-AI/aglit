import schema from '@aglit-ai/types/schema/mobile-native-device-asset-read.schema.json';
import recentSchema from '@aglit-ai/types/schema/mobile-native-device-recent-chats.schema.json';
import { privateAssetRequest, createRuntimeApiClient, RuntimeApiEndpoint } from '@aglit-ai/types';
import { performVerifiedMobileDeviceRequest, type NativeDeviceAssetContext } from './verifiedMobileDeviceRequest';
export type { NativeDeviceAssetContext } from './verifiedMobileDeviceRequest';
const denied = (message: string, status = 403) => Object.assign(new Error(message), { status });

/** This capability reads authorized images; it never exposes keys or a general HTTP proxy. */
export async function readMobileNativeDeviceRequest(
  input: unknown,
  getContext: () => NativeDeviceAssetContext
): Promise<unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw denied('invalid_asset_request', 400);
  const value = input as Record<string, unknown>;
  const contract = value.type === recentSchema.properties.type.const ? recentSchema : schema;
  const isRecent = contract === recentSchema;
  if (Object.keys(value).some(key => !Object.prototype.hasOwnProperty.call(contract.properties, key)) ||
      contract.required.some(key => !Object.prototype.hasOwnProperty.call(value, key))) throw denied('invalid_asset_request', 400);
  for (const [key, definition] of Object.entries(contract.properties)) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    const rules = definition as { type?: string; const?: string; pattern?: string; minLength?: number; maxLength?: number; minimum?: number; maximum?: number };
    const entry = value[key];
    if (rules.type === 'integer') {
      if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < rules.minimum! || entry > rules.maximum!) throw denied('invalid_asset_request', 400);
      continue;
    }
    if (rules.type === 'boolean') {
      if (typeof entry !== 'boolean') throw denied('invalid_asset_request', 400);
      continue;
    }
    if (typeof entry !== 'string' || (rules.const && entry !== rules.const) ||
        (rules.minLength && entry.length < rules.minLength) ||
        (rules.maxLength && entry.length > rules.maxLength) ||
        (rules.pattern && !new RegExp(rules.pattern).test(entry))) throw denied('invalid_asset_request', 400);
  }
  const deviceId = value.deviceId as string;
  const context = getContext();
  let request: { method: 'GET' | 'POST'; path: string; body?: unknown };
  if (isRecent) {
    const client = createRuntimeApiClient({ baseUrl: context.runtimeBaseUrl, context: 'remote' });
    request = { method: 'GET', path: client.url(RuntimeApiEndpoint.LIST_CHATS, {}, { query: {
      deviceId, limit: value.limit as number, offset: value.offset as number,
      ...(value.employeeId ? { employeeId: value.employeeId as string } : {}),
      ...(value.includeHidden !== undefined ? { includeHidden: value.includeHidden as boolean } : {}),
      ...(value.remoteAuthUserEmail ? { remoteAuthUserEmail: value.remoteAuthUserEmail as string } : {}),
    } }) };
  } else {
    const path = value.path as string;
    const url = new URL(path, context.runtimeBaseUrl);
    const keys = [...url.searchParams.keys()];
    if (url.origin !== new URL(context.runtimeBaseUrl).origin || url.hash ||
        url.searchParams.get('deviceId') !== deviceId ||
        new Set(keys).size !== keys.length ||
        (url.searchParams.has('employeeId') && url.searchParams.get('employeeId') !== 'root-agent') ||
        keys.some(key =>
          !['deviceId', 'employeeId', 'workspaceId', 'devicePreviewVersion', 't', 'captureMode'].includes(key)) ||
        (url.searchParams.has('captureMode') && url.searchParams.get('captureMode') !== 'cached')) throw denied('invalid_asset_request', 400);
    const assetRequest = privateAssetRequest('GET', path);
    if (assetRequest.method !== 'POST' || !assetRequest.path.startsWith('/remote-access/api/assets/read?') ||
        !/\.(?:png|jpe?g|webp|gif)$/i.test(url.pathname)) throw denied('invalid_asset_request', 400);
    request = { ...assetRequest, method: 'POST' };
  }
  const payload = await performVerifiedMobileDeviceRequest(value.scopeId as string, deviceId, request, getContext);
  if (isRecent) return payload;
  if (!payload || payload._binary !== true || payload.encoding !== 'base64' ||
      typeof payload.data !== 'string' || payload.data.length > 5592408 ||
      payload.data.length === 0 || payload.data.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload.data) ||
      !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(String(payload.contentType))) {
    throw denied('authenticated_image_required');
  }
  return { dataBase64: payload.data, contentType: payload.contentType as string };
}
