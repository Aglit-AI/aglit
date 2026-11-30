import { RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types';

export interface NativeRuntimeOperation {
  operationId: string;
  pathParams: Record<string, string>;
  query: Record<string, string | string[]>;
  body?: unknown;
  stream?: boolean;
}
export interface PreparedNativeRuntimeOperation {
  method: string;
  path: string;
  query: URLSearchParams;
  body?: unknown;
  stream: boolean;
}
// Shared base operations use localSdk metadata locally and inherit the remote
// viewer boundary when mounted remotely. Admit only the existing viewer subset.
const sharedViewerOperations = new Set([
  'listAgents', 'getAgent', 'getAgentDevices', 'listEmployeeStreamDevices',
  'listChats', 'activeChatsStream', 'getChat', 'getAgentChatConfig', 'initSession', 'stopChat',
  'executeAgentTool', 'providerStreamPublic', 'sessionEventsStream', 'getSessionLiveStreams',
  'getSessionQueue', 'getPendingMessage', 'queuePendingMessage', 'updateAgentMode', 'updateVoiceMode',
  'approveToolPublic', 'rejectToolPublic', 'startDesktopLiveStream', 'stopDesktopLiveStream',
  'createRemoteDesktopWebRtcSession', 'connectRemoteDesktopWebRtcHost', 'getLiveStreamState',
  'getRegisteredDeviceWebRtcVideo', 'getRegisteredDeviceWebRtcFrame', 'getRemoteDesktopWebRtcEvents',
  'getRemoteDesktopWebRtcSession', 'deleteRemoteDesktopWebRtcSession', 'submitRemoteDesktopWebRtcInput',
  'getRemoteDesktopWebRtcClipboard', 'setRemoteDesktopWebRtcOffer', 'setRemoteDesktopWebRtcAnswer',
  'addRemoteDesktopWebRtcIceCandidate', 'getAgentSessionAsset', 'getSessionAsset', 'readSessionAsset',
]);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const boundedString = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 32768 && !/[\u0000-\u001f\u007f]/.test(value);

/** Canonical operation descriptors only. The caller cannot supply an origin,
 * arbitrary path, authorization headers, local-only operation or device override.
 * The destination still authorizes every operation through its viewer boundary. */
export function prepareNativeRuntimeOperation(input: unknown, deviceId: string): PreparedNativeRuntimeOperation {
  if (!record(input) || Object.keys(input).some(key => !['operationId', 'pathParams', 'query', 'body', 'stream'].includes(key)) ||
      typeof input.operationId !== 'string' || !Object.prototype.hasOwnProperty.call(RUNTIME_API_ROUTE_DEFS, input.operationId) ||
      !record(input.pathParams) || !record(input.query) || (input.stream !== undefined && typeof input.stream !== 'boolean'))
    throw Error('Closed native runtime operation required');
  const operationId = input.operationId as keyof typeof RUNTIME_API_ROUTE_DEFS;
  const definition = RUNTIME_API_ROUTE_DEFS[operationId];
  if ((!definition.security.includes('oauth') && !sharedViewerOperations.has(operationId)) || definition.nativeMainOnly || definition.desktopSettingsOnly ||
      !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(definition.method))
    throw Error('Authenticated remote runtime operation required');
  if (Object.keys(input.pathParams).sort().join(',') !== [...definition.params].sort().join(','))
    throw Error('Exact canonical route parameters required');
  let path: string = definition.expressPath;
  for (const [key, value] of Object.entries(input.pathParams)) {
    if (!boundedString(value) || !value || value.length > 1024)
      throw Error('Exact canonical route parameters required');
    path = path.replace(`:${key}`, encodeURIComponent(value));
  }
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(input.query)) {
    if (!definition.queryParams.includes(key)) throw Error('Unknown runtime query parameter');
    const values = Array.isArray(value) ? value : [value];
    if (!values.length || values.length > 32 || values.some(item => !boundedString(item)))
      throw Error('Bounded runtime query required');
    if (key === 'deviceId' && (values.length !== 1 || values[0] !== deviceId))
      throw Error('Native target device changed');
    for (const item of values) query.append(key, item as string);
  }
  if (path.length + query.toString().length > 32768) throw Error('Runtime request too large');
  if (definition.method === 'GET' && input.body !== undefined) throw Error('GET body unavailable');
  return { method: definition.method, path, query, body: input.body, stream: input.stream === true };
}
