import { isProviderMediaFanoutEnabled } from '../../../../shared/remote-media/remote-media-transport-policy';
import { normalizePrimaryDesktopStreamId } from '@aglit-ai/types';
import { readLocalSdkAuthorizationToken } from '../sdk/local-sdk-authorization';

export type PersistentPublisherOrchestrationRequest = {
  employeeId: string;
  deviceId: string;
  displayId?: number | null;
  streamId: string;
  streamType: 'desktop' | 'app' | 'browser';
  sessionId: string;
  appId?: string;
  appName?: string;
  windowId?: string;
  windowTitle?: string;
  viewerSessionId?: string;
  forceRestart?: boolean;
  publicApiBaseUrl?: string;
};

/**
 * Older remote clients used `desktop` as the primary-display stream id while the
 * desktop runtime and current clients use `display-1`. Treat those names as one
 * source before the persistent publisher lifecycle sees them; otherwise a viewer
 * refresh can tear down a healthy publisher and immediately recapture the same
 * physical display under its other alias.
 */
export const normalizePersistentPublisherOrchestrationRequest = (
  request: PersistentPublisherOrchestrationRequest
): PersistentPublisherOrchestrationRequest => {
  const streamId = normalizePrimaryDesktopStreamId(
    request.streamId,
    request.streamType,
    request.displayId
  );
  return streamId !== request.streamId
    ? { ...request, streamId: streamId!, displayId: request.displayId ?? 1 }
    : request;
};

const PUBLISHER_REQUEST_KEYS = new Set<keyof PersistentPublisherOrchestrationRequest>([
  'employeeId',
  'deviceId',
  'displayId',
  'streamId',
  'streamType',
  'sessionId',
  'appId',
  'appName',
  'windowId',
  'windowTitle',
  'viewerSessionId',
  'forceRestart',
  'publicApiBaseUrl',
]);

export const parsePersistentPublisherOrchestrationRequest = (
  value: unknown
): PersistentPublisherOrchestrationRequest | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (
    Object.keys(candidate).some(
      key => !PUBLISHER_REQUEST_KEYS.has(key as keyof PersistentPublisherOrchestrationRequest)
    )
  ) {
    return null;
  }
  for (const key of ['employeeId', 'deviceId', 'streamId', 'sessionId'] as const) {
    if (typeof candidate[key] !== 'string' || !candidate[key].trim()) return null;
  }
  if (!['desktop', 'app', 'browser'].includes(String(candidate.streamType))) return null;
  if (
    candidate.displayId !== undefined &&
    candidate.displayId !== null &&
    (typeof candidate.displayId !== 'number' || !Number.isInteger(candidate.displayId))
  ) {
    return null;
  }
  for (const key of [
    'appId',
    'appName',
    'windowId',
    'windowTitle',
    'viewerSessionId',
    'publicApiBaseUrl',
  ] as const) {
    if (candidate[key] !== undefined && typeof candidate[key] !== 'string') return null;
  }
  if (candidate.forceRestart !== undefined && typeof candidate.forceRestart !== 'boolean') {
    return null;
  }
  return normalizePersistentPublisherOrchestrationRequest(
    candidate as PersistentPublisherOrchestrationRequest
  );
};

type PersistentPublisherOrchestrator = (
  request: PersistentPublisherOrchestrationRequest
) => Promise<void>;

let localOrchestrator: PersistentPublisherOrchestrator | null = null;

export const registerLocalPersistentPublisherOrchestrator = (
  orchestrator: PersistentPublisherOrchestrator | null
): void => {
  localOrchestrator = orchestrator;
};

export const orchestrateLocalPersistentPublisher = async (
  request: PersistentPublisherOrchestrationRequest
): Promise<boolean> => {
  if (!isProviderMediaFanoutEnabled()) return false;
  if (!localOrchestrator) return false;
  await localOrchestrator(normalizePersistentPublisherOrchestrationRequest(request));
  return true;
};

/**
 * Standalone dev API and Electron main are separate processes. Forward publisher lifecycle work
 * over the authenticated localhost bridge instead of relying on a process-local singleton.
 */
export const orchestrateElectronBridgePersistentPublisher = async (
  request: PersistentPublisherOrchestrationRequest,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> => {
  if (!isProviderMediaFanoutEnabled()) return false;
  if (process.env.NODE_ENV === 'production' || process.env.AGLIT_SUPERVISED_GENERATION === '1') {
    return false;
  }
  const token = readLocalSdkAuthorizationToken();
  const port = Number.parseInt(process.env.ELECTRON_BRIDGE_PORT || '', 10);
  if (!token || !Number.isFinite(port) || port <= 0) {
    return false;
  }
  try {
    const response = await fetchImpl(
      `http://127.0.0.1:${port}/bridge/persistent-publisher/orchestrate`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-aglit-bridge-token': token,
        },
        body: JSON.stringify(normalizePersistentPublisherOrchestrationRequest(request)),
      }
    );
    return response.ok;
  } catch {
    return false;
  }
};
