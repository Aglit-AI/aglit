import type { WebRtcFileDropChunkV1 } from '@aglit-ai/types/device-control';
import { acceptFileDropChunk, cancelFileDropTransfers } from '../services/core/desktop/remote-desktop-file-drop-transfer';
import { registeredAppWindow } from '../services/devices/app-device-surfaces';
import type { BaseRouter } from '../utils/base-router';
import { Response, Router, RequestHandler } from 'express';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { RegisteredIphoneAdapter } from '../services/tool/first-party-providers/iphone/tools/registered-iphone-adapter';
import { AndroidTool } from '../services/tool/first-party-providers/android/tools/android-tool';
import { RegisteredDeviceVideoMetadata } from '../services/devices/registered-device-video-metadata';
import { captureRegisteredDeviceScreen } from '../services/devices/registered-device-capture';
import { admitRegisteredDevice } from '../services/devices/registered-device-admission';
import { container } from 'tsyringe';
import { registeredDeviceScopeMiddleware, type RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { emitEventToSession } from '../services/chat/chat-orchestrator-service';
import {
  RemoteDesktopWebRtcService,
  filterWebRtcSessionsForCurrentRuntimeGeneration,
  getRemoteDesktopWebRtcIceServers,
  resolveRemoteDesktopWebRtcIceServers,
  summarizeRemoteDesktopWebRtcIceServers,
  type RemoteDesktopWebRtcSessionTarget,
} from '../services/core/desktop/remote-desktop-webrtc-service';
import { DesktopService } from '../services/core/desktop-automation-service';
import {
  dispatchWebRtcInput,
  clearRemoteDesktopInputTargetCache,
  readRemoteClipboardText,
  type WebRtcInputCoordinateSystem,
  type WebRtcInputMessage,
  type WebRtcInputTarget,
} from '../services/core/desktop/remote-desktop-webrtc-input-dispatch';
import { RemoteDesktopHostService } from '../services/core/desktop/remote-desktop-host-service';
import { emitRemoteDesktopWebRtcRequest } from '../services/core/desktop/remote-desktop-webrtc-request-bus';
import { StreamStateRepository } from '../runtime/desktop-streams';
import { RemoteSessionService } from '../services/remote/remote-session-service';
import type { RemoteAccessService } from '../services/remote/remote-access-service';
import { SystemSettingsService } from '../services/system-settings-service';
import { isAuthorizedRemoteDesktopInputTarget } from './remote-desktop-webrtc-input-target';
import { getMacWebRtcAppInputCapabilities } from '../services/core/desktop/macos-webrtc-input-worker';
import { streamRemoteDesktopSignaling } from './remote-desktop-webrtc-signaling-sse';
import { getRestrictedTeamRole } from './remote-worker-api-gate';
import { remoteClientRequestContext } from '../services/remote/remote-client-request-context';
import { isReceiveOnlyDesktopOffer } from './remote-desktop-watch-offer';

export interface RemoteDesktopWebRtcSubrouterOptions {
  securityMiddleware: RequestHandler | RequestHandler[];
  cryptoMiddleware?: RequestHandler;
  validateSessionOwner?: (req: RemoteAccessRequest, res: Response, sessionId: string) => boolean;
  logPrefix: string;
  routePrefix?: string;
}

// Owner partition keys remain native-only; the viewer receives display/routing metadata.
const publicSessionTarget = (target: RemoteDesktopWebRtcSessionTarget | undefined) => {
  if (!target) return undefined;
  const { attachmentOwnerKey, ...publicTarget } = target;
  // Only the registered-device authorization middleware supplies this key.
  return {
    ...publicTarget,
    ...(attachmentOwnerKey && target.registeredDeviceId && target.primaryLaptopDeviceId
      ? { registeredDeviceAdmitted: true as const } : {}),
  };
};

const getRemoteDesktopWebRtcService = () => container.resolve(RemoteDesktopWebRtcService);
const issueViewerTurn = (session: ReturnType<RemoteDesktopWebRtcService['createSession']>) => {
  if (session.tailnetOnly || !session.remoteClientSessionId || !container.isRegistered('RemoteAccessService')) return null;
  return container.resolve<RemoteAccessService>('RemoteAccessService').issueRemoteDesktopTurnIceServer(session.sessionId);
};
const readHostTailnetOnly = async (): Promise<boolean> => {
  const { remoteDesktopTailnetOnly } = await container.resolve(SystemSettingsService).getSettings();
  if (remoteDesktopTailnetOnly === undefined) return false;
  if (typeof remoteDesktopTailnetOnly !== 'boolean') {
    throw new Error('Invalid host desktop transport policy');
  }
  return remoteDesktopTailnetOnly;
};
const getRemoteDesktopHostService = () => container.resolve(RemoteDesktopHostService);
const getDesktopService = () => container.resolve(DesktopService);
const getStreamStateRepository = () => container.resolve(StreamStateRepository);
const WEBRTC_HOST_READY_TIMEOUT_MS = 30_000;
const WEBRTC_HOST_READY_FAST_ACK_TIMEOUT_MS = 500;
const DIRECT_DESKTOP_HOST_READY_HINT_MS = 75;
const ROOT_EMPLOYEE_ID = 'root-agent';
const MAX_REGISTERED_INPUTS_ACKNOWLEDGED_EARLY = 4;
const registeredInputsInFlight = new Map<string, number>();

type RemoteDesktopMediaFanout = {
  transport: 'cloudflare-stream-whep';
  playbackUrl: string;
};

// All remote media uses the authenticated direct WebRTC session and ICE/TURN.
export const getCloudflareStreamFanout = (
  _target?: RemoteDesktopWebRtcSessionTarget
): RemoteDesktopMediaFanout | null => null;

export const buildRemoteDesktopWebRtcRoutePath = (
  routePrefix: string | undefined,
  suffix: string
): string => {
  const normalizedPrefix =
    typeof routePrefix === 'string' ? routePrefix.trim().replace(/\/+$/, '') : '/chats';
  const normalizedSuffix = suffix.startsWith('/') ? suffix : `/${suffix}`;
  return normalizedPrefix ? `${normalizedPrefix}${normalizedSuffix}` : normalizedSuffix;
};

const waitForWebRtcHostReady = async (webrtcSessionId: string, hostAttemptId: string): Promise<boolean | null> =>
  new Promise<boolean | null>(resolve => {
    const pendingMap =
      (globalThis as any).pendingWebrtcHostReady ||
      ((globalThis as any).pendingWebrtcHostReady = new Map());
    const previous = pendingMap.get(webrtcSessionId);
    if (previous) {
      clearTimeout(previous.timer);
      previous.resolve(false);
    }
    const timer = setTimeout(() => {
      if (pendingMap.get(webrtcSessionId)?.hostAttemptId !== hostAttemptId) return;
      pendingMap.delete(webrtcSessionId);
      // Only an expired waiter is a timeout. The host explicitly reports false on startup failure.
      resolve(null);
    }, WEBRTC_HOST_READY_TIMEOUT_MS);
    pendingMap.set(webrtcSessionId, { resolve, timer, hostAttemptId });
  });

const peekWebRtcHostReady = async (
  hostReadyPromise: Promise<boolean | null>,
  timeoutMs = WEBRTC_HOST_READY_FAST_ACK_TIMEOUT_MS,
): Promise<boolean> =>
  Promise.race([
    hostReadyPromise.then(ready => ready === true),
    new Promise<boolean>(resolve => {
      setTimeout(() => resolve(false), timeoutMs);
    }),
  ]);

const resolveRequestIceServers = async (req: RemoteAccessRequest) => {
  const localGuest = customerGuestConsoleReceipt(req);
  if (localGuest) {
    // Only the enrolled, private SDK boundary can issue this receipt. A body,
    // query parameter or worker header cannot select local transport authority.
    await localGuest.assertCurrent();
    return [];
  }
  return resolveRemoteDesktopWebRtcIceServers();
};

const decryptRemoteAccessBodyIfNeeded = (
  req: RemoteAccessRequest,
  res: Response,
  logPrefix: string
): boolean => {
  if (!req.encryptionKey) {
    return true;
  }

  const remoteSessionService = container.resolve(RemoteSessionService);
  if (!remoteSessionService.isEncryptedEnvelope(req.body)) {
    // A key-bound remote session must seal its SDP and ICE candidates. Sealed, the DTLS
    // fingerprints are protected end to end by the device-signed session key, so a relay
    // cannot substitute its own; in plaintext anything on the signaling path could.
    // The remote-access auth middleware opens sealed bodies before this router and records
    // the opened body as decryptedBody; only a request opened there was sealed on the wire.
    const body = req.body as Record<string, unknown> | null | undefined;
    const openedUpstream = (req as RemoteAccessRequest & { decryptedBody?: unknown }).decryptedBody;
    if (body && typeof body === 'object' && openedUpstream === undefined &&
        ['sdp', 'candidate', 'candidates'].some(key => key in body)) {
      res.status(400).json({ success: false, error: 'Signaling for an encrypted session must be sealed.' });
      return false;
    }
    return true;
  }

  try {
    req.body = remoteSessionService.decryptPayloadWithKey(req.encryptionKey, req.body);
    return true;
  } catch (error) {
    console.error(`❌ [${logPrefix}] Failed to decrypt remote-access request body:`, error);
    res.status(400).json({
      success: false,
      error: 'Encrypted payload could not be decrypted.',
    });
    return false;
  }
};

const getRequestedTarget = (body: unknown): RemoteDesktopWebRtcSessionTarget | undefined => {
  if (!body || typeof body !== 'object') {
    return undefined;
  }

  const payload = body as Record<string, unknown>;
  const registeredDeviceId = typeof payload.registeredDeviceId === 'string' ? payload.registeredDeviceId : undefined;
  const streamType =
    payload.streamType === 'desktop' ||
    payload.streamType === 'app' ||
    payload.streamType === 'browser'
      ? payload.streamType
      : undefined;
  const appId =
    typeof payload.appId === 'string' && payload.appId.trim().length > 0
      ? payload.appId.trim()
      : undefined;
  const appName =
    typeof payload.appName === 'string' && payload.appName.trim().length > 0
      ? payload.appName.trim()
      : undefined;
  const windowId =
    typeof payload.windowId === 'string' && payload.windowId.trim().length > 0
      ? payload.windowId.trim()
      : undefined;
  const windowTitle =
    typeof payload.windowTitle === 'string' && payload.windowTitle.trim().length > 0
      ? payload.windowTitle.trim()
      : undefined;
  const displayId =
    typeof payload.displayId === 'number' && Number.isFinite(payload.displayId)
      ? payload.displayId
      : null;
  const captureSpeakerAudio =
    typeof payload.captureSpeakerAudio === 'boolean' ? payload.captureSpeakerAudio : undefined;
  const sendViewerMicrophoneAudio =
    typeof payload.sendViewerMicrophoneAudio === 'boolean'
      ? payload.sendViewerMicrophoneAudio
      : undefined;
  const fanoutOnly = typeof payload.fanoutOnly === 'boolean' ? payload.fanoutOnly : undefined;

  if (
    !registeredDeviceId &&
    !streamType &&
    !appId &&
    !appName &&
    !windowId &&
    !windowTitle &&
    displayId == null &&
    captureSpeakerAudio === undefined &&
    sendViewerMicrophoneAudio === undefined &&
    fanoutOnly === undefined
  ) {
    return undefined;
  }

  return {
    ...(registeredDeviceId ? {
      registeredDeviceId,
      primaryLaptopDeviceId: typeof payload.deviceId === 'string' ? payload.deviceId : undefined,
    } : {}),
    ...(streamType ? { streamType } : {}),
    ...(appId ? { appId } : {}),
    ...(appName ? { appName } : {}),
    ...(windowId ? { windowId } : {}),
    ...(windowTitle ? { windowTitle } : {}),
    ...(displayId != null ? { displayId } : {}),
    ...(captureSpeakerAudio !== undefined ? { captureSpeakerAudio } : {}),
    ...(sendViewerMicrophoneAudio !== undefined ? { sendViewerMicrophoneAudio } : {}),
    ...(fanoutOnly !== undefined ? { fanoutOnly } : {}),
  };
};

const getAdmittedSessionTarget = (req: RemoteAccessRequest): RemoteDesktopWebRtcSessionTarget | undefined => {
  const device = req.registeredDeviceTarget;
  if (!device) return getRequestedTarget(req.body);
  const binding = {
    registeredDeviceId: device.deviceId,
    attachmentOwnerKey: device.attachmentOwnerKey,
    primaryLaptopDeviceId: device.primaryLaptopDeviceId,
  };
  if (device.access === 'shared-simulator') {
    return { ...binding, streamType: 'desktop', captureSpeakerAudio: false, sendViewerMicrophoneAudio: false };
  }
  return { ...getRequestedTarget(req.body), ...binding };
};

const deriveRequestedStreamId = (body: unknown): string => {
  if (!body || typeof body !== 'object') {
    return '';
  }

  const payload = body as Record<string, unknown>;
  const explicitStreamId =
    typeof payload.streamId === 'string' && payload.streamId.trim().length > 0
      ? payload.streamId.trim()
      : '';
  if (explicitStreamId) {
    return explicitStreamId;
  }

  const streamType =
    payload.streamType === 'desktop' ||
    payload.streamType === 'app' ||
    payload.streamType === 'browser'
      ? payload.streamType
      : undefined;
  const windowId =
    typeof payload.windowId === 'string' && payload.windowId.trim().length > 0
      ? payload.windowId.trim()
      : '';
  const displayId =
    typeof payload.displayId === 'number' && Number.isFinite(payload.displayId)
      ? payload.displayId
      : null;

  if (streamType === 'desktop') {
    if (displayId != null) {
      return `display-${displayId}`;
    }
    if (windowId) {
      return windowId;
    }
  }

  if ((streamType === 'app' || streamType === 'browser') && windowId) {
    return windowId;
  }

  if (windowId) {
    return windowId;
  }

  return '';
};

const resolveStreamUpdatedAt = (stream: Record<string, unknown>): number => {
  const updatedAt = typeof stream.updatedAt === 'number' ? stream.updatedAt : 0;
  const timestamp = typeof stream.timestamp === 'number' ? stream.timestamp : 0;
  return Math.max(updatedAt, timestamp);
};

const deriveRequestedStreamIdFromState = async (
  employeeId: string,
  chatSessionId: string
): Promise<string> => {
  const state = await getStreamStateRepository().loadStateAsync(employeeId, chatSessionId);
  let preferred: Record<string, unknown> | undefined;
  for (const entry of Object.values(state)) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.streamId !== 'string' ||
      entry.streamId.trim().length === 0 ||
      entry.status !== 'running'
    ) {
      continue;
    }

    const desktop = entry.appId === 'desktop';
    const preferredDesktop = preferred?.appId === 'desktop';
    if (
      !preferred ||
      (!desktop && preferredDesktop) ||
      (desktop === preferredDesktop && resolveStreamUpdatedAt(entry) > resolveStreamUpdatedAt(preferred))
    ) {
      preferred = entry;
    }
  }
  return typeof preferred?.streamId === 'string' ? preferred.streamId.trim() : '';
};

const toFiniteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const toTrimmedString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

export const resolveWebRtcRequestEmployeeId = (
  req: Pick<RemoteAccessRequest, 'body' | 'query' | 'resolvedAgent'>
): string | null => {
  const bodyEmployeeId = toTrimmedString(req.body?.employeeId);
  const resolvedEmployeeId = toTrimmedString(req.resolvedAgent?.employeeId);
  const queryEmployeeId = toTrimmedString(req.query?.employeeId);

  if (!bodyEmployeeId || bodyEmployeeId === ROOT_EMPLOYEE_ID) {
    if (resolvedEmployeeId && resolvedEmployeeId !== ROOT_EMPLOYEE_ID) {
      return resolvedEmployeeId;
    }
    if (queryEmployeeId && queryEmployeeId !== ROOT_EMPLOYEE_ID) {
      return queryEmployeeId;
    }
  }

  return bodyEmployeeId ?? resolvedEmployeeId ?? queryEmployeeId;
};

const parseCoordinateSystem = (value: unknown): WebRtcInputCoordinateSystem | undefined =>
  value === 'viewport' || value === 'window' || value === 'windowNormalized' ||
  value === 'display' || value === 'screen'
    ? value
    : undefined;

const parseWebRtcInputTarget = (value: unknown): WebRtcInputTarget | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const streamType =
    record.streamType === 'desktop' ||
    record.streamType === 'app' ||
    record.streamType === 'browser'
      ? record.streamType
      : null;
  if (!streamType) {
    return null;
  }
  const chatSessionId = toTrimmedString(record.chatSessionId);
  const streamId = toTrimmedString(record.streamId);
  const webrtcSessionId = toTrimmedString(record.webrtcSessionId);
  if (!chatSessionId || !streamId || !webrtcSessionId) {
    return null;
  }
  const tabId = toFiniteNumber(record.tabId);
  const displayId = toFiniteNumber(record.displayId);
  return {
    streamType,
    chatSessionId,
    streamId,
    webrtcSessionId,
    ...(toTrimmedString(record.registeredDeviceId) ? { registeredDeviceId: toTrimmedString(record.registeredDeviceId)! } : {}),
    ...(toTrimmedString(record.appId) ? { appId: toTrimmedString(record.appId) ?? undefined } : {}),
    ...(toTrimmedString(record.windowId)
      ? { windowId: toTrimmedString(record.windowId) ?? undefined }
      : {}),
    ...(tabId !== null ? { tabId: Math.trunc(tabId) } : {}),
    ...(displayId !== null ? { displayId: Math.trunc(displayId) } : {}),
  };
};

const parseWebRtcInputTelemetry = (record: Record<string, unknown>) => {
  const seq = toFiniteNumber(record.seq);
  const sentAt = toFiniteNumber(record.sentAt);
  const clientSentAtEpochMs = toFiniteNumber(record.clientSentAtEpochMs);
  const inputDebugId = toTrimmedString(record.inputDebugId);
  return {
    ...(seq !== null ? { seq: Math.trunc(seq) } : {}),
    ...(sentAt !== null ? { sentAt } : {}),
    ...(clientSentAtEpochMs !== null ? { clientSentAtEpochMs } : {}),
    ...(inputDebugId ? { inputDebugId } : {}),
  };
};

export const parseWebRtcInputMessage = (body: unknown): WebRtcInputMessage | null => {
  if (!body || typeof body !== 'object') {
    return null;
  }
  const record = body as Record<string, unknown>;
  const type = toTrimmedString(record.type);
  const target = parseWebRtcInputTarget(record.target);
  const coordinateSystem = parseCoordinateSystem(record.coordinateSystem);
  const telemetry = parseWebRtcInputTelemetry(record);
  if (!type || !target) {
    return null;
  }
  switch (type) {
    case 'focus':
      return { type: 'focus', target, ...telemetry };
    case 'move': {
      const x = toFiniteNumber(record.x);
      const y = toFiniteNumber(record.y);
      return x === null || y === null
        ? null
        : {
            type: 'move',
            target,
            x,
            y,
            ...(coordinateSystem ? { coordinateSystem } : {}),
            ...telemetry,
          };
    }
    case 'mouseDown':
    case 'mouseDrag':
    case 'mouseUp': {
      const x = toFiniteNumber(record.x);
      const y = toFiniteNumber(record.y);
      return x === null || y === null
        ? null
        : {
            type,
            target,
            x,
            y,
            clickType: record.clickType === 'right' ? 'right' : 'left',
            ...(coordinateSystem ? { coordinateSystem } : {}),
            ...telemetry,
          };
    }
    case 'click': {
      const x = toFiniteNumber(record.x);
      const y = toFiniteNumber(record.y);
      return x === null || y === null
        ? null
        : {
            type: 'click',
            target,
            x,
            y,
            clickType:
              record.clickType === 'right' || record.clickType === 'double'
                ? record.clickType
                : 'left',
            ...(coordinateSystem ? { coordinateSystem } : {}),
            ...telemetry,
          };
    }
    case 'drag': {
      const fromX = toFiniteNumber(record.fromX);
      const fromY = toFiniteNumber(record.fromY);
      const toX = toFiniteNumber(record.toX);
      const toY = toFiniteNumber(record.toY);
      return fromX === null || fromY === null || toX === null || toY === null
        ? null
        : {
            type: 'drag',
            target,
            fromX,
            fromY,
            toX,
            toY,
            ...(coordinateSystem ? { coordinateSystem } : {}),
            ...telemetry,
          };
    }
    case 'scroll':
      return {
        type: 'scroll',
        target,
        ...(toFiniteNumber(record.deltaX) !== null
          ? { deltaX: toFiniteNumber(record.deltaX) ?? 0 }
          : {}),
        ...(toFiniteNumber(record.deltaY) !== null
          ? { deltaY: toFiniteNumber(record.deltaY) ?? 0 }
          : {}),
        ...(toFiniteNumber(record.x) !== null ? { x: toFiniteNumber(record.x) ?? 0 } : {}),
        ...(toFiniteNumber(record.y) !== null ? { y: toFiniteNumber(record.y) ?? 0 } : {}),
        ...(coordinateSystem ? { coordinateSystem } : {}),
        ...telemetry,
      };
    case 'gesture': {
      const gestureType =
        record.gestureType === 'touchpad_expand' || record.gestureType === 'show_desktop'
          ? record.gestureType
          : null;
      if (!gestureType) {
        return null;
      }
      return {
        type: 'gesture',
        target,
        gestureType,
        ...(toFiniteNumber(record.x) !== null ? { x: toFiniteNumber(record.x) ?? 0 } : {}),
        ...(toFiniteNumber(record.y) !== null ? { y: toFiniteNumber(record.y) ?? 0 } : {}),
        ...(coordinateSystem ? { coordinateSystem } : {}),
        ...telemetry,
      };
    }
    case 'type':
      return typeof record.text === 'string'
        ? {
            type: 'type',
            target,
            text: record.text,
            ...(record.sensitive === true ? { sensitive: true } : {}),
            ...telemetry,
          }
        : null;
    case 'clipboard':
      return typeof record.text === 'string'
        ? {
            type: 'clipboard',
            target,
            text: record.text,
            ...(record.sensitive === true ? { sensitive: true } : {}),
            ...telemetry,
          }
        : null;
    case 'key': {
      const held = record.keyEvent === 'down' || record.keyEvent === 'up' || record.keyHoldId !== undefined || record.keyHoldRenew !== undefined;
      if (held) {
        const fields = ['type', 'target', 'key', 'keyEvent', 'keyHoldId', 'keyHoldRenew', 'modifiers', 'repeat', 'seq', 'sentAt', 'clientSentAtEpochMs', 'inputDebugId', 'employeeId'];
        const targetFields = ['streamType', 'appId', 'windowId', 'chatSessionId', 'streamId', 'webrtcSessionId', 'deviceId'];
        if (target.streamType !== 'app' || Object.keys(record).some(field => !fields.includes(field)) ||
            Object.keys(record.target as object).some(field => !targetFields.includes(field)) ||
            typeof record.key !== 'string' || !/^[a-z0-9]{1,24}$/i.test(record.key) ||
            typeof record.keyHoldId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(record.keyHoldId) ||
            !['down', 'up'].includes(String(record.keyEvent)) || record.repeat !== undefined && record.repeat !== 1 ||
            record.keyHoldRenew !== undefined && (record.keyHoldRenew !== true || record.keyEvent !== 'down') ||
            record.modifiers !== undefined && (!record.modifiers || typeof record.modifiers !== 'object' || Array.isArray(record.modifiers) ||
              Object.entries(record.modifiers).some(([key, value]) => !['shift', 'control', 'option', 'command'].includes(key) || typeof value !== 'boolean')) ||
            JSON.stringify(record).length > 4096) return null;
        return { type: 'key', target, key: record.key, keyEvent: record.keyEvent as 'down' | 'up',
          keyHoldId: record.keyHoldId, ...(record.keyHoldRenew === true ? { keyHoldRenew: true as const } : {}),
          ...(record.modifiers ? { modifiers: record.modifiers as NonNullable<Extract<WebRtcInputMessage, { type: 'key' }>['modifiers']> } : {}),
          ...telemetry };
      }
      if (record.keyEvent !== undefined && record.keyEvent !== 'press') return null;
      return typeof record.key === 'string' &&
        (record.repeat === undefined ||
          (typeof record.repeat === 'number' &&
            Number.isInteger(record.repeat) &&
            record.repeat >= 1 &&
            record.repeat <= 32))
        ? {
            type: 'key',
            target,
            key: record.key,
            ...(typeof record.repeat === 'number' && record.repeat > 1
              ? { repeat: record.repeat }
              : {}),
            ...(record.modifiers && typeof record.modifiers === 'object'
              ? { modifiers: record.modifiers }
              : {}),
            ...telemetry,
          }
        : null;
    }
    default:
      return null;
  }
};

const getSubmittedSdp = (req: { body?: unknown; rawBody?: Buffer }): string => {
  if (typeof req.body === 'string') {
    return req.body;
  }
  if (req.body && typeof req.body === 'object' && typeof (req.body as any).sdp === 'string') {
    return (req.body as any).sdp;
  }
  if (req.rawBody instanceof Buffer && req.rawBody.length > 0) {
    return req.rawBody.toString('utf8');
  }
  return '';
};

const getSubmittedPeerRole = (
  req: { body?: unknown; get?: (header: string) => string | undefined },
  fallback: 'host' | 'viewer'
): 'host' | 'viewer' => {
  if (req.body && typeof req.body === 'object') {
    if ((req.body as any).from === 'viewer') {
      return 'viewer';
    }
    if ((req.body as any).from === 'host') {
      return 'host';
    }
  }
  return req.get?.('X-Aglit-WebRTC-From') === 'viewer' ? 'viewer' : fallback;
};

export function addRemoteDesktopWebRtcRoutes(
  router: Router,
  options: RemoteDesktopWebRtcSubrouterOptions,
  localRouter?: BaseRouter
): void {
  const { securityMiddleware, cryptoMiddleware, validateSessionOwner, logPrefix, routePrefix } =
    options;

  const middleware: RequestHandler[] = Array.isArray(securityMiddleware)
    ? [...securityMiddleware]
    : [securityMiddleware];
  if (cryptoMiddleware) {
    middleware.push(cryptoMiddleware);
  }
  middleware.push(registeredDeviceScopeMiddleware, (req, res, next) => {
    const { webrtcSessionId } = req.params;
    if (webrtcSessionId && getRestrictedTeamRole(req) &&
        (!webrtcSessionId.startsWith('rdw-watch-') || !remoteClientRequestContext.getStore())) {
      res.status(403).json({ error: 'team_role_forbidden' });
      return;
    }
    next();
  });
  const routePath = (suffix: string): string =>
    buildRemoteDesktopWebRtcRoutePath(routePrefix, suffix);

  // JSON signaling and PNG frame payloads share the authenticated IPC/HTTP controller.
  // Continuous binary video stays on the HTTP streaming transport.
  const register = (method: 'GET' | 'POST' | 'DELETE', path: string, ...handlers: RequestHandler[]) => {
    if (!localRouter || path.endsWith('/device-video')) {
      router[method.toLowerCase() as 'get'](path, ...handlers);
      return;
    }
    localRouter.registerRoute({ method, path, handler: async (req, res) => {
      const run = async (index: number): Promise<void> => {
        const handler = handlers[index];
        if (!handler) return;
        let next: Promise<void> | undefined;
        await handler(req, res, error => {
          next = error ? Promise.reject(error) : run(index + 1);
        });
        await next;
      };
      await run(0);
    } });
  };

  register('GET',
    routePath('/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/device-video'),
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const { sessionId, webrtcSessionId } = req.params;
      if (validateSessionOwner && !validateSessionOwner(req, res, sessionId)) return;
      const target = req.registeredDeviceTarget;
      const stillBound = () => {
        const session = getRemoteDesktopWebRtcService().getSession(webrtcSessionId);
        return Boolean(target && session && session.chatSessionId === sessionId &&
          session.employeeId === req.employeeId && session.target?.registeredDeviceId === target.deviceId &&
          session.target.attachmentOwnerKey === target.attachmentOwnerKey &&
          session.target.primaryLaptopDeviceId === target.primaryLaptopDeviceId);
      };
      if (!target || !stillBound()) return res.status(403).json({ error: 'Registered stream target mismatch' });
      if (target.connection.transport !== 'ios_bridge' && target.connection.transport !== 'adb') {
        return res.status(503).json({ error: 'Continuous native video source unavailable' });
      }
      const controller = new AbortController();
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      const stop = () => {
        controller.abort();
        void reader?.cancel().catch(() => undefined);
      };
      res.once('close', stop);
      // A deleted signaling lease must also stop an encoder that is stalled
      // and has not produced another packet. This timer exists only per reader.
      const leaseTimer = setInterval(() => {
        if (!stillBound()) { stop(); res.destroy(); }
      }, 250);
      try {
        const source = target.connection.transport === 'ios_bridge'
          ? await new RegisteredIphoneAdapter().openRegisteredVideo(target.connection, controller.signal)
          : await new AndroidTool().openRegisteredVideo(target.connection, controller.signal);
        reader = source.getReader();
        const metadata = new RegisteredDeviceVideoMetadata(target.deviceId, target.connection);
        if (controller.signal.aborted || !stillBound()) throw new Error('Registered video lease ended');
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        while (!controller.signal.aborted) {
          const packet = await reader.read();
          if (packet.done) break;
          if (!stillBound()) throw new Error('Registered video lease ended');
          metadata.push(packet.value);
          if (!res.write(packet.value)) await once(res, 'drain', { signal: controller.signal });
        }
        res.end();
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        // A viewer that closed the stream aborts it; that is not a capture failure.
        if (!controller.signal.aborted) console.error(`❌ [${logPrefix}] Registered native video unavailable`, {
          registeredDeviceId: target.deviceId, transport: target.connection.transport, reason,
        });
        if (!res.headersSent && !res.destroyed) {
          res.status(503).json({ error: 'Continuous native video source unavailable', reason });
        } else if (!res.destroyed) res.destroy();
      } finally {
        clearInterval(leaseTimer);
        res.off('close', stop);
        stop();
      }
    }
  );

  register('GET',
    routePath('/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/device-frame'),
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const { sessionId, webrtcSessionId } = req.params;
      if (validateSessionOwner && !validateSessionOwner(req, res, sessionId)) return;
      const session = getRemoteDesktopWebRtcService().getSession(webrtcSessionId);
      if (!session || session.chatSessionId !== sessionId) {
        return res.status(404).json({ error: 'Signaling session not found' });
      }
      const target = req.registeredDeviceTarget;
      if (!target || session.employeeId !== req.employeeId ||
          session.target?.registeredDeviceId !== target.deviceId ||
          session.target.attachmentOwnerKey !== target.attachmentOwnerKey ||
          session.target.primaryLaptopDeviceId !== target.primaryLaptopDeviceId) {
        return res.status(403).json({ error: 'Registered stream target mismatch' });
      }
      try {
        const frame = await captureRegisteredDeviceScreen(target.deviceId, target.connection, async () => {
          const current = getRemoteDesktopWebRtcService().getSession(webrtcSessionId);
          if (!current || current.employeeId !== req.employeeId || current.chatSessionId !== sessionId ||
              current.target?.registeredDeviceId !== target.deviceId ||
              current.target.attachmentOwnerKey !== target.attachmentOwnerKey ||
              current.target.primaryLaptopDeviceId !== target.primaryLaptopDeviceId)
            throw Error('Registered capture signaling scope changed');
          const admitted = await admitRegisteredDevice(req.employeeId!, { deviceId: target.deviceId }, 'screen_view');
          if (JSON.stringify(admitted.connection) !== JSON.stringify(target.connection))
            throw Error('Registered capture assignment changed');
        });
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ registeredDeviceId: target.deviceId, pngBase64: frame.toString('base64') });
      } catch (error) {
        // Keep the error text stable for viewers; carry and log the real refusal.
        const reason = error instanceof Error ? error.message : String(error);
        console.error(`❌ [${logPrefix}] Registered screen capture unavailable`, {
          registeredDeviceId: target.deviceId, transport: target.connection.transport, reason,
        });
        return res.status(503).json({ error: 'Registered screen capture unavailable', reason });
      }
    }
  );

  register('GET',
    routePath('/remote-desktop/webrtc/host'),
    ...middleware,
    async (_req: RemoteAccessRequest, res: Response) => {
      const webrtc = getRemoteDesktopWebRtcService();
      return res.json(getRemoteDesktopHostService().getStatus(webrtc));
    }
  );

  register('POST',
    routePath('/remote-desktop/webrtc/connect'),
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const startedAt = Date.now();
      try {
        if (!decryptRemoteAccessBodyIfNeeded(req, res, logPrefix)) {
          return;
        }
        const watchOnly = Boolean(getRestrictedTeamRole(req));
        if (watchOnly && !remoteClientRequestContext.getStore()) {
          return res.status(403).json({ error: 'team_role_forbidden' });
        }
        const requestedTarget = getAdmittedSessionTarget(req);
        if (watchOnly && requestedTarget) requestedTarget.sendViewerMicrophoneAudio = false;
        if (requestedTarget?.fanoutOnly === true) {
          return res.status(410).json({success: false, error: 'Direct WebRTC is required', code: 'direct_webrtc_required'});
        }
        if (req.registeredDeviceTarget?.connection.transport === 'app') {
          const window = await registeredAppWindow(req.registeredDeviceTarget.connection);
          Object.assign(requestedTarget!, { streamType:'app', appId:req.registeredDeviceTarget.connection.appId,
            windowId:String(window.id), appProcessId:window.ownerProcessId, displayId:undefined,
            appName:'Device control', windowTitle:window.title });
        }
        const hostContext = getRemoteDesktopHostService().resolveConnectContext({
          employeeId: resolveWebRtcRequestEmployeeId(req),
          sessionId: toTrimmedString(req.body?.sessionId),
          chatSessionId: toTrimmedString(req.body?.chatSessionId),
          streamId: deriveRequestedStreamId(req.body),
          target: requestedTarget,
        });
        if (
          hostContext.chatSessionId !== getRemoteDesktopHostService().getDefaultSessionId() &&
          validateSessionOwner &&
          !validateSessionOwner(req, res, hostContext.chatSessionId)
        ) {
          return;
        }
        const tailnetOnly = await readHostTailnetOnly();
        const iceServers = tailnetOnly ? [] : await resolveRequestIceServers(req);
        const webrtc = getRemoteDesktopWebRtcService();
        const fanout = getCloudflareStreamFanout(requestedTarget);
        const hostTarget = fanout
          ? { ...(requestedTarget ?? {}), fanoutOnly: true }
          : requestedTarget;
        // Direct viewers may have no remote client binding. Recheck after
        // target and ICE resolution, immediately before allocating the host.
        if (!await container.resolve(SystemSettingsService).isAnywhereAccessEnabled() || req.socket?.destroyed)
          return res.status(403).json({ error: 'remote_control_disabled' });
        const session = webrtc.createSession(
          hostContext.employeeId,
          hostContext.chatSessionId,
          hostContext.streamId,
          hostTarget,
          iceServers,
          tailnetOnly,
          watchOnly
        );
        const sessionIceServers = session.iceServers ?? getRemoteDesktopWebRtcIceServers();
        const hostAttemptId = randomUUID();
        const hostReadyPromise = waitForWebRtcHostReady(session.sessionId, hostAttemptId);
        emitEventToSession(hostContext.chatSessionId, {
          type: 'remote_desktop_webrtc_request',
          sessionId: hostContext.chatSessionId,
          data: {
            hostAttemptId,
            streamId: hostContext.streamId,
            webrtcSessionId: session.sessionId,
            viewerEmail: session.viewerEmail,
            chatSessionId: hostContext.chatSessionId,
            employeeId: hostContext.employeeId,
            iceServers: sessionIceServers,
            tailnetOnly: session.tailnetOnly,
            ...(requestedTarget?.registeredDeviceId ? {
              registeredDeviceId: requestedTarget.registeredDeviceId,
              attachmentOwnerKey: requestedTarget.attachmentOwnerKey,
              primaryLaptopDeviceId: requestedTarget.primaryLaptopDeviceId,
            } : {}),
            ...(requestedTarget?.streamType ? { streamType: requestedTarget.streamType } : {}),
            ...(requestedTarget?.appId ? { appId: requestedTarget.appId } : {}),
            ...(requestedTarget?.appName ? { appName: requestedTarget.appName } : {}),
            ...(requestedTarget?.windowId ? { windowId: requestedTarget.windowId } : {}),
            ...(requestedTarget?.windowTitle ? { windowTitle: requestedTarget.windowTitle } : {}),
            ...(requestedTarget?.displayId != null ? { displayId: requestedTarget.displayId } : {}),
            ...(requestedTarget?.captureSpeakerAudio !== undefined
              ? { captureSpeakerAudio: requestedTarget.captureSpeakerAudio }
              : {}),
            ...(requestedTarget?.sendViewerMicrophoneAudio !== undefined
              ? { sendViewerMicrophoneAudio: requestedTarget.sendViewerMicrophoneAudio }
              : {}),
            ...(fanout ? { fanoutOnly: true } : {}),
          },
          timestamp: new Date().toISOString(),
        });
        emitRemoteDesktopWebRtcRequest({
          hostAttemptId,
          viewerEmail: session.viewerEmail,
          employeeId: hostContext.employeeId,
          streamId: hostContext.streamId,
          webrtcSessionId: session.sessionId,
          chatSessionId: hostContext.chatSessionId,
          iceServers: sessionIceServers,
          tailnetOnly: session.tailnetOnly,
          ...(requestedTarget?.registeredDeviceId ? {
              registeredDeviceId: requestedTarget.registeredDeviceId,
              attachmentOwnerKey: requestedTarget.attachmentOwnerKey,
              primaryLaptopDeviceId: requestedTarget.primaryLaptopDeviceId,
            } : {}),
            ...(requestedTarget?.streamType ? { streamType: requestedTarget.streamType } : {}),
          ...(requestedTarget?.appId ? { appId: requestedTarget.appId } : {}),
          ...(requestedTarget?.appName ? { appName: requestedTarget.appName } : {}),
          ...(requestedTarget?.windowId ? { windowId: requestedTarget.windowId } : {}),
          ...(requestedTarget?.windowTitle ? { windowTitle: requestedTarget.windowTitle } : {}),
          ...(requestedTarget?.displayId != null ? { displayId: requestedTarget.displayId } : {}),
          ...(requestedTarget?.captureSpeakerAudio !== undefined
            ? { captureSpeakerAudio: requestedTarget.captureSpeakerAudio }
            : {}),
          ...(requestedTarget?.sendViewerMicrophoneAudio !== undefined
            ? { sendViewerMicrophoneAudio: requestedTarget.sendViewerMicrophoneAudio }
            : {}),
          ...(fanout ? { fanoutOnly: true } : {}),
        });

        hostReadyPromise.then(hostReady => {
          if (hostReady === null) {
            console.warn(`⚠️ [${logPrefix}] Device WebRTC host readiness timed out`, {
              chatSessionId: hostContext.chatSessionId,
              employeeId: hostContext.employeeId,
              streamId: hostContext.streamId,
              webrtcSessionId: session.sessionId,
              elapsedMs: Date.now() - startedAt,
              host: getRemoteDesktopHostService().getStatus(webrtc),
            });
          }
        });
        // The session stores offers until the host's signaling reader starts.
        // Let a direct viewer prepare its offer while the host acquires capture.
        const directDesktop = session.chatSessionId.startsWith('stream-only-') &&
          !requestedTarget?.registeredDeviceId && (requestedTarget?.streamType ?? 'desktop') === 'desktop';
        const [hostReady, viewerTurn] = await Promise.all([
          peekWebRtcHostReady(hostReadyPromise, directDesktop ? DIRECT_DESKTOP_HOST_READY_HINT_MS : undefined),
          issueViewerTurn(session),
        ]);
        const hostStatus = getRemoteDesktopHostService().getStatus(webrtc);

        console.log(`📡 [${logPrefix}] Device WebRTC host connect:complete`, {
          chatSessionId: hostContext.chatSessionId,
          employeeId: hostContext.employeeId,
          streamId: hostContext.streamId,
          webrtcSessionId: session.sessionId,
          elapsedMs: Date.now() - startedAt,
          hostReady,
        });
        if (viewerTurn) res.setHeader('Cache-Control', 'no-store');
        return res.json({
          success: true,
          sessionId: session.sessionId,
          chatSessionId: session.chatSessionId,
          employeeId: session.employeeId,
          streamId: session.streamId,
          target: publicSessionTarget(session.target),
          iceServers: viewerTurn ? [...sessionIceServers, viewerTurn] : sessionIceServers,
          tailnetOnly: session.tailnetOnly,
          createdAt: session.createdAt,
          hostReady,
          host: hostStatus,
          ...(fanout ? { fanout } : {}),
        });
      } catch (error: any) {
        console.error(`❌ [${logPrefix}] Failed to connect remote desktop WebRTC host:`, error);
        return res.status(500).json({
          success: false,
          error: error?.message || 'Failed to connect remote desktop WebRTC host',
        });
      }
    }
  );

  register('POST',
    routePath('/:sessionId/remote-desktop/webrtc/sessions'),
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const startedAt = Date.now();
      try {
        if (!decryptRemoteAccessBodyIfNeeded(req, res, logPrefix)) {
          return;
        }
        const chatSessionId = req.params?.sessionId;
        const watchOnly = Boolean(getRestrictedTeamRole(req));
        if (watchOnly && !remoteClientRequestContext.getStore()) {
          return res.status(403).json({ error: 'team_role_forbidden' });
        }
        const requestedTarget = getAdmittedSessionTarget(req);
        if (watchOnly && requestedTarget) requestedTarget.sendViewerMicrophoneAudio = false;
        if (requestedTarget?.fanoutOnly === true) {
          return res.status(410).json({success: false, error: 'Direct WebRTC is required', code: 'direct_webrtc_required'});
        }
        if (req.registeredDeviceTarget?.connection.transport === 'app') {
          const window = await registeredAppWindow(req.registeredDeviceTarget.connection);
          Object.assign(requestedTarget!, { streamType:'app', appId:req.registeredDeviceTarget.connection.appId,
            windowId:String(window.id), appProcessId:window.ownerProcessId, displayId:undefined,
            appName:'Device control', windowTitle:window.title });
        }
        const hostContext = getRemoteDesktopHostService().resolveConnectContext({
          employeeId: resolveWebRtcRequestEmployeeId(req),
          sessionId: chatSessionId,
          streamId: deriveRequestedStreamId(req.body),
          target: requestedTarget,
        });
        const requestEmployeeId = hostContext.employeeId;
        if (!chatSessionId) {
          return res.status(400).json({ success: false, error: 'Session ID is required' });
        }
        if (validateSessionOwner && !validateSessionOwner(req, res, chatSessionId)) {
          return;
        }
        const streamId =
          hostContext.streamId ||
          (await deriveRequestedStreamIdFromState(requestEmployeeId, hostContext.chatSessionId));
        if (!streamId) {
          return res.status(400).json({ success: false, error: 'streamId is required' });
        }
        const tailnetOnly = await readHostTailnetOnly();
        const iceServers = tailnetOnly ? [] : await resolveRequestIceServers(req);
        console.log(`📡 [${logPrefix}] WebRTC session create:start`, {
          chatSessionId,
          employeeId: requestEmployeeId,
          streamId,
          target: requestedTarget ?? null,
          hasRemoteSession: Boolean(req.remoteSession),
          hasEncryptionKey: Boolean(req.encryptionKey),
          iceServers: summarizeRemoteDesktopWebRtcIceServers(iceServers),
        });
        // Advertise holds only when this packaged native helper confirms expiry
        // and exact-owner cleanup. Old helpers remain usable for viewing/presses.
        let appInputCapabilities;
        if (!watchOnly && process.platform === 'darwin' && requestedTarget?.streamType === 'app' && !requestedTarget.registeredDeviceId) {
          try { appInputCapabilities = await getMacWebRtcAppInputCapabilities(); }
          catch { console.warn(`[${logPrefix}] Native app held-key capability is unavailable`); }
        }
        const webrtc = getRemoteDesktopWebRtcService();
        const fanout = getCloudflareStreamFanout(requestedTarget);
        const hostTarget = fanout
          ? { ...(requestedTarget ?? {}), fanoutOnly: true }
          : requestedTarget;
        // Direct viewers may have no remote client binding. Recheck after
        // target and ICE resolution, immediately before allocating the host.
        if (!await container.resolve(SystemSettingsService).isAnywhereAccessEnabled() || req.socket?.destroyed)
          return res.status(403).json({ error: 'remote_control_disabled' });
        const session = webrtc.createSession(
          requestEmployeeId,
          chatSessionId,
          streamId,
          hostTarget,
          iceServers,
          tailnetOnly,
          watchOnly
        );
        const sessionIceServers = session.iceServers ?? getRemoteDesktopWebRtcIceServers();
        const hostAttemptId = randomUUID();
        const hostReadyPromise = waitForWebRtcHostReady(session.sessionId, hostAttemptId);
        emitEventToSession(chatSessionId, {
          type: 'remote_desktop_webrtc_request',
          sessionId: chatSessionId,
          data: {
            hostAttemptId,
            streamId,
            webrtcSessionId: session.sessionId,
            viewerEmail: session.viewerEmail,
            chatSessionId,
            employeeId: requestEmployeeId,
            iceServers: sessionIceServers,
            tailnetOnly: session.tailnetOnly,
            ...(requestedTarget?.registeredDeviceId ? {
              registeredDeviceId: requestedTarget.registeredDeviceId,
              attachmentOwnerKey: requestedTarget.attachmentOwnerKey,
              primaryLaptopDeviceId: requestedTarget.primaryLaptopDeviceId,
            } : {}),
            ...(requestedTarget?.streamType ? { streamType: requestedTarget.streamType } : {}),
            ...(requestedTarget?.appId ? { appId: requestedTarget.appId } : {}),
            ...(requestedTarget?.appName ? { appName: requestedTarget.appName } : {}),
            ...(requestedTarget?.windowId ? { windowId: requestedTarget.windowId } : {}),
            ...(requestedTarget?.windowTitle ? { windowTitle: requestedTarget.windowTitle } : {}),
            ...(requestedTarget?.displayId != null ? { displayId: requestedTarget.displayId } : {}),
            ...(requestedTarget?.captureSpeakerAudio !== undefined
              ? { captureSpeakerAudio: requestedTarget.captureSpeakerAudio }
              : {}),
            ...(requestedTarget?.sendViewerMicrophoneAudio !== undefined
              ? { sendViewerMicrophoneAudio: requestedTarget.sendViewerMicrophoneAudio }
              : {}),
            ...(fanout ? { fanoutOnly: true } : {}),
          },
          timestamp: new Date().toISOString(),
        });
        emitRemoteDesktopWebRtcRequest({
          hostAttemptId,
          ...(requestEmployeeId ? { employeeId: requestEmployeeId } : {}),
          streamId,
          webrtcSessionId: session.sessionId,
          viewerEmail: session.viewerEmail,
          chatSessionId,
          iceServers: sessionIceServers,
          tailnetOnly: session.tailnetOnly,
          ...(requestedTarget?.registeredDeviceId ? {
              registeredDeviceId: requestedTarget.registeredDeviceId,
              attachmentOwnerKey: requestedTarget.attachmentOwnerKey,
              primaryLaptopDeviceId: requestedTarget.primaryLaptopDeviceId,
            } : {}),
            ...(requestedTarget?.streamType ? { streamType: requestedTarget.streamType } : {}),
          ...(requestedTarget?.appId ? { appId: requestedTarget.appId } : {}),
          ...(requestedTarget?.appName ? { appName: requestedTarget.appName } : {}),
          ...(requestedTarget?.windowId ? { windowId: requestedTarget.windowId } : {}),
          ...(requestedTarget?.windowTitle ? { windowTitle: requestedTarget.windowTitle } : {}),
          ...(requestedTarget?.displayId != null ? { displayId: requestedTarget.displayId } : {}),
          ...(requestedTarget?.captureSpeakerAudio !== undefined
            ? { captureSpeakerAudio: requestedTarget.captureSpeakerAudio }
            : {}),
          ...(requestedTarget?.sendViewerMicrophoneAudio !== undefined
            ? { sendViewerMicrophoneAudio: requestedTarget.sendViewerMicrophoneAudio }
            : {}),
          ...(fanout ? { fanoutOnly: true } : {}),
        });
        hostReadyPromise.then(hostReady => {
          if (hostReady === null) {
            console.warn(`⚠️ [${logPrefix}] WebRTC session create host readiness timed out`, {
              chatSessionId,
              employeeId: requestEmployeeId,
              streamId,
              webrtcSessionId: session.sessionId,
              elapsedMs: Date.now() - startedAt,
              host: getRemoteDesktopHostService().getStatus(webrtc),
            });
          }
        });
        const [hostReady, viewerTurn] = await Promise.all([
          peekWebRtcHostReady(hostReadyPromise),
          issueViewerTurn(session),
        ]);
        console.log(
          `📡 [${logPrefix}] Created remote desktop WebRTC session ${session.sessionId} for ${chatSessionId}/${streamId}`
        );
        console.log(`📡 [${logPrefix}] WebRTC session create:complete`, {
          chatSessionId,
          employeeId: requestEmployeeId,
          streamId,
          webrtcSessionId: session.sessionId,
          iceServers: summarizeRemoteDesktopWebRtcIceServers(sessionIceServers),
          elapsedMs: Date.now() - startedAt,
          hostReady,
        });
        if (viewerTurn) res.setHeader('Cache-Control', 'no-store');
        return res.json({
          success: true,
          sessionId: session.sessionId,
          chatSessionId: session.chatSessionId,
          streamId: session.streamId,
          target: publicSessionTarget(session.target),
          iceServers: viewerTurn ? [...sessionIceServers, viewerTurn] : sessionIceServers,
          tailnetOnly: session.tailnetOnly,
          createdAt: session.createdAt,
          hostReady,
          ...(appInputCapabilities ? { appInputCapabilities } : {}),
          ...(fanout ? { fanout } : {}),
        });
      } catch (error: any) {
        console.error(`❌ [${logPrefix}] Failed to create remote desktop WebRTC session:`, error);
        return res.status(500).json({
          success: false,
          error: error?.message || 'Failed to create remote desktop WebRTC session',
        });
      }
    }
  );

  register('GET',
    routePath('/remote-desktop/webrtc/sessions'),
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const since = Number.parseInt(String(req.query?.since ?? '0'), 10);
      const cursor = Number.isFinite(since) ? since : 0;
      const requestedWait = Number.parseInt(String(req.query?.waitMs ?? '0'), 10);
      const deadline =
        Date.now() + (Number.isFinite(requestedWait) ? Math.max(0, Math.min(requestedWait, 25_000)) : 0);
      const webrtc = getRemoteDesktopWebRtcService();
      const closed = new AbortController();
      req.once('close', () => closed.abort());
      let routedSessions = await filterWebRtcSessionsForCurrentRuntimeGeneration(
        webrtc.listSessionsSince(cursor)
      );
      while (!routedSessions.length && Date.now() < deadline && !closed.signal.aborted) {
        await webrtc.waitForChange(deadline - Date.now(), closed.signal);
        routedSessions = await filterWebRtcSessionsForCurrentRuntimeGeneration(
          webrtc.listSessionsSince(cursor)
        );
      }
      if (closed.signal.aborted) return;
      return res.json({ success: true, sessions: routedSessions });
    }
  );

  register('POST',
    routePath('/:sessionId/remote-desktop/webrtc/input'),
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      if (getRestrictedTeamRole(req)) return res.status(403).json({ error: 'team_role_forbidden' });
      try {
        if (!decryptRemoteAccessBodyIfNeeded(req, res, logPrefix)) {
          return;
        }
        const chatSessionId = req.params?.sessionId;
        const requestEmployeeId = toTrimmedString(req.body?.employeeId);
        if (!chatSessionId || !requestEmployeeId) {
          return res
            .status(400)
            .json({ success: false, error: 'sessionId and employeeId are required' });
        }
        if (validateSessionOwner && !validateSessionOwner(req, res, chatSessionId)) {
          return;
        }
        const chunkWire = req.body?.type === 'fileDropChunkV1';
        const chunkTarget = chunkWire ? parseWebRtcInputTarget(req.body.target) : null;
        const chunkFields = ['type','target','employeeId','transferId','chunkIndex','chunkCount',
          'name','mimeType','size','dataBase64','x','y','coordinateSystem','seq','sentAt',
          'clientSentAtEpochMs','inputDebugId'];
        const inputMessage = chunkWire
          ? chunkTarget && !Object.keys(req.body).some(key => !chunkFields.includes(key))
            ? { ...req.body, type: 'fileDropChunkV1', target: chunkTarget } as WebRtcFileDropChunkV1
            : null
          : parseWebRtcInputMessage(req.body);
        if (!inputMessage) {
          return res.status(400).json({ success: false, error: 'Invalid WebRTC input payload' });
        }
        const inputTarget = inputMessage.target;
        if (inputTarget.webrtcSessionId?.startsWith('rdw-watch-')) {
          return res.status(403).json({ error: 'team_role_forbidden' });
        }
        const webrtcSession = getRemoteDesktopWebRtcService().getSession(
          inputTarget.webrtcSessionId
        );
        let activeStream = webrtcSession
          ? null
          : (getStreamStateRepository().loadState(requestEmployeeId, chatSessionId)?.[
              inputTarget.streamId
            ] ?? null);
        let authorized = isAuthorizedRemoteDesktopInputTarget({
          activeStream,
          chatSessionId,
          directSession: webrtcSession,
          requestEmployeeId,
          target: inputTarget,
        });
        if (!authorized && !webrtcSession) {
          activeStream =
            getStreamStateRepository().loadFreshState(requestEmployeeId, chatSessionId)?.[
              inputTarget.streamId
            ] ?? null;
          authorized = isAuthorizedRemoteDesktopInputTarget({
            activeStream,
            chatSessionId,
            directSession: null,
            requestEmployeeId,
            target: inputTarget,
          });
        }
        if (!authorized) {
          // Scope correlation only: never log key, text, clipboard, or pointer payloads.
          console.warn('[RemoteDesktopWebRTC] Input target admission rejected', {
            chatSessionId,
            requestEmployeeId,
            webrtcSessionId: inputTarget.webrtcSessionId,
            targetChatSessionId: inputTarget.chatSessionId,
            targetStreamId: inputTarget.streamId,
            targetStreamType: inputTarget.streamType,
            registeredDeviceId: inputTarget.registeredDeviceId ?? null,
            directSession: webrtcSession ? {
              chatSessionId: webrtcSession.chatSessionId,
              employeeId: webrtcSession.employeeId,
              streamId: webrtcSession.streamId,
              streamType: webrtcSession.target?.streamType,
              registeredDeviceId: webrtcSession.target?.registeredDeviceId ?? null,
            } : null,
            activeStream: activeStream ? {
              sessionId: activeStream.sessionId,
              employeeId: activeStream.employeeId,
              streamId: activeStream.streamId,
              status: activeStream.status,
              type: activeStream.type,
              appId: activeStream.appId,
            } : null,
          });
          return res.status(409).json({
            success: false,
            error: 'WebRTC input target does not match the requested chat and stream session',
          });
        }
        if (inputMessage.type === 'fileDropChunkV1') {
          // Assembly is deliberately after the same owner and target admission as
          // every other input. A retired signaling session cannot finish a transfer.
          if (!webrtcSession || webrtcSession.employeeId !== requestEmployeeId)
            return res.status(409).json({ success:false, error:'Original WebRTC session and employee required' });
          const isCurrent = () => {
            const current=getRemoteDesktopWebRtcService().getSession(inputTarget.webrtcSessionId);
            return Boolean(current && current.createdAt===webrtcSession.createdAt &&
              current.remoteClientSessionId===webrtcSession.remoteClientSessionId &&
              isAuthorizedRemoteDesktopInputTarget({activeStream:null,chatSessionId,
                directSession:current,requestEmployeeId,target:inputTarget}));
          };
          let complete;
          try { complete = acceptFileDropChunk(requestEmployeeId, chatSessionId, inputMessage, isCurrent); }
          catch { return res.status(400).json({ success:false, error:'Invalid or unavailable versioned file transfer' }); }
          if (!complete) return res.json({ success:true, accepted:true });
          try {
            if (!isCurrent()) return res.status(409).json({ success:false, error:'File transfer session ended' });
            // Keep the bounded reservation until this one complete-file action settles.
            await dispatchWebRtcInput(requestEmployeeId, chatSessionId, complete.message, () => {
              if (!isCurrent()) throw new Error('File transfer session ended');
            });
            return res.json({ success:true, accepted:true });
          } finally { complete.release(); }
        }
        if (
          inputMessage.type === 'click' &&
          /^device-ios-[0-9a-f]{24}$/.test(inputTarget.registeredDeviceId ?? '') &&
          'inputDebugId' in inputMessage &&
          typeof inputMessage.inputDebugId === 'string' &&
          /^click-[a-z0-9]{1,16}-\d{1,16}$/.test(inputMessage.inputDebugId)
        ) {
          console.info('[RemoteDesktopWebRTC] Authorized iPhone proxy tap', { inputDebugId: inputMessage.inputDebugId });
        }
        if (webrtcSession?.target?.registeredDeviceId &&
            ['click', 'drag', 'type', 'key'].includes(inputMessage.type)) {
          const viewerSessionId = remoteClientRequestContext.getStore();
          const signalingSessionId = webrtcSession.sessionId;
          const inFlight = registeredInputsInFlight.get(signalingSessionId) ?? 0;
          const dispatch = dispatchWebRtcInput(requestEmployeeId, chatSessionId, inputMessage);
          if (req.query.inputAck === 'queued' && viewerSessionId &&
              webrtcSession.remoteClientSessionId === viewerSessionId && webrtcSession.answerSdp &&
              inFlight < MAX_REGISTERED_INPUTS_ACKNOWLEDGED_EARLY) {
            // The dispatcher still executes input once and in order. A bounded
            // number of outstanding acknowledgments keeps the browser responsive
            // without allowing an unresponsive device to build up a long queue.
            registeredInputsInFlight.set(signalingSessionId, inFlight + 1);
            void dispatch.catch(error => {
              const needsApproval = error instanceof Error &&
                /UI Automation was not authorized|WebDriverAgent startup is still in progress/i.test(error.message);
              const warning = needsApproval ? 'iphone-approval-required' : 'unconfirmed';
              console.warn('[RemoteDesktopWebRTC] Registered input outcome:', warning);
              getRemoteDesktopWebRtcService().reportRegisteredInputWarning(
                signalingSessionId, viewerSessionId, warning
              );
            }).catch(() => {
              console.warn('[RemoteDesktopWebRTC] Could not publish the registered input warning');
            }).finally(() => {
              const remaining = (registeredInputsInFlight.get(signalingSessionId) ?? 1) - 1;
              if (remaining > 0) registeredInputsInFlight.set(signalingSessionId, remaining);
              else registeredInputsInFlight.delete(signalingSessionId);
            });
          } else {
            // Preserve backpressure and the native result for older clients.
            await dispatch;
          }
          return res.json({ success: true, accepted: true });
        }
        // Authorization and queue admission are the HTTP contract. Input execution can involve
        // native automation and must not hold the viewer's fallback queue open until that work
        // completes: a slow host response otherwise turns typing and scrolling into multi-second
        // bursts. dispatchWebRtcInput synchronously admits ordered input to its per-stream queue
        // before returning the promise, so acknowledge immediately and report execution failures
        // asynchronously without sacrificing host-side ordering.
        void dispatchWebRtcInput(requestEmployeeId, chatSessionId, inputMessage).catch(error => {
          console.error(`❌ [${logPrefix}] Failed to execute accepted WebRTC input:`, error);
        });
        return res.json({ success: true, accepted: true });
      } catch (error: any) {
        console.error(`❌ [${logPrefix}] Failed to dispatch WebRTC input:`, error);
        return res.status(500).json({
          success: false,
          error: error?.message || 'Failed to dispatch WebRTC input',
        });
      }
    }
  );

  register('GET',
    routePath('/:sessionId/remote-desktop/webrtc/clipboard'),
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      if (getRestrictedTeamRole(req)) return res.status(403).json({ error: 'team_role_forbidden' });
      try {
        const chatSessionId = req.params?.sessionId;
        const requestEmployeeId = toTrimmedString(req.query?.employeeId);
        if (!chatSessionId || !requestEmployeeId) {
          return res
            .status(400)
            .json({ success: false, error: 'sessionId and employeeId are required' });
        }
        if (validateSessionOwner && !validateSessionOwner(req, res, chatSessionId)) {
          return;
        }
        const text = await readRemoteClipboardText();
        return res.json({ success: true, text, mimeType: 'text/plain' });
      } catch (error: any) {
        console.error(`❌ [${logPrefix}] Failed to read WebRTC clipboard:`, error);
        return res.status(500).json({
          success: false,
          error: error?.message || 'Failed to read remote clipboard',
        });
      }
    }
  );

  register('POST',
    routePath('/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/offer'),
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      if (!decryptRemoteAccessBodyIfNeeded(req, res, logPrefix)) {
        return;
      }
      const chatSessionId = req.params?.sessionId;
      const webrtcSessionId = req.params?.webrtcSessionId;
      const requestEmployeeId = toTrimmedString(req.body?.employeeId);
      const sdp = typeof req.body?.sdp === 'string' ? req.body.sdp : '';
      const from = req.body?.from === 'host' ? 'host' : 'viewer';

      if (!chatSessionId || !webrtcSessionId || !requestEmployeeId || !sdp) {
        return res.status(400).json({
          success: false,
          error: 'sessionId, webrtcSessionId, employeeId, and sdp are required',
        });
      }
      if (validateSessionOwner && !validateSessionOwner(req, res, chatSessionId)) {
        return;
      }

      const webrtc = getRemoteDesktopWebRtcService();
      const existingSession = webrtc.getSession(webrtcSessionId);
      if (!existingSession || existingSession.chatSessionId !== chatSessionId) {
        return res.status(404).json({ success: false, error: 'WebRTC session not found' });
      }
      if (existingSession.employeeId !== requestEmployeeId) {
        return res.status(403).json({ success: false, error: 'WebRTC session agent mismatch' });
      }
      if (webrtcSessionId.startsWith('rdw-watch-') && (from !== 'viewer' || !isReceiveOnlyDesktopOffer(sdp))) {
        return res.status(403).json({ error: 'watch_only_media_required' });
      }
      const session = webrtc.setOffer(webrtcSessionId, from, sdp);
      if (!session) {
        return res.status(404).json({ success: false, error: 'WebRTC session not found' });
      }
      return res.json({
        success: true,
        sessionId: session.sessionId,
        updatedAt: session.updatedAt,
      });
    }
  );

  register('POST',
    routePath('/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/answer'),
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      if (getRestrictedTeamRole(req)) return res.status(403).json({ error: 'team_role_forbidden' });
      if (!decryptRemoteAccessBodyIfNeeded(req, res, logPrefix)) {
        return;
      }
      const chatSessionId = req.params?.sessionId;
      const webrtcSessionId = req.params?.webrtcSessionId;
      const requestEmployeeId = toTrimmedString(req.body?.employeeId);
      const sdp = getSubmittedSdp(req).trim();
      const from = getSubmittedPeerRole(req, 'host');

      if (!chatSessionId || !webrtcSessionId || !requestEmployeeId || !sdp) {
        return res.status(400).json({
          success: false,
          error: 'sessionId, webrtcSessionId, employeeId, and sdp are required',
        });
      }
      if (validateSessionOwner && !validateSessionOwner(req, res, chatSessionId)) {
        return;
      }

      const webrtc = getRemoteDesktopWebRtcService();
      const existingSession = webrtc.getSession(webrtcSessionId);
      if (!existingSession || existingSession.chatSessionId !== chatSessionId) {
        return res.status(404).json({ success: false, error: 'WebRTC session not found' });
      }
      if (existingSession.employeeId !== requestEmployeeId) {
        return res.status(403).json({ success: false, error: 'WebRTC session agent mismatch' });
      }
      if (webrtcSessionId.startsWith('rdw-watch-') && from !== 'host') {
        return res.status(403).json({ error: 'watch_only_media_required' });
      }
      const session = webrtc.setAnswer(webrtcSessionId, from, sdp);
      if (!session) {
        return res.status(404).json({ success: false, error: 'WebRTC session not found' });
      }
      return res.json({
        success: true,
        sessionId: session.sessionId,
        updatedAt: session.updatedAt,
      });
    }
  );

  register('POST',
    routePath('/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/ice'),
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      if (!decryptRemoteAccessBodyIfNeeded(req, res, logPrefix)) {
        return;
      }
      const chatSessionId = req.params?.sessionId;
      const webrtcSessionId = req.params?.webrtcSessionId;
      const requestEmployeeId = toTrimmedString(req.body?.employeeId);
      const from = req.body?.from === 'host' ? 'host' : 'viewer';
      const candidate = req.body?.candidate;
      if (getRestrictedTeamRole(req) && from !== 'viewer') {
        return res.status(403).json({ error: 'team_role_forbidden' });
      }

      if (!chatSessionId || !webrtcSessionId || !requestEmployeeId) {
        return res.status(400).json({
          success: false,
          error: 'sessionId, webrtcSessionId, and employeeId are required',
        });
      }
      if (validateSessionOwner && !validateSessionOwner(req, res, chatSessionId)) {
        return;
      }
      if (candidate === undefined) {
        console.warn(
          `⚠️ [${logPrefix}] Ignoring WebRTC ICE request with missing candidate for ${chatSessionId}/${webrtcSessionId}`
        );
        return res.json({
          success: true,
          sessionId: webrtcSessionId,
          updatedAt: Date.now(),
          ignored: true,
        });
      }

      const webrtc = getRemoteDesktopWebRtcService();
      const existingSession = webrtc.getSession(webrtcSessionId);
      if (!existingSession || existingSession.chatSessionId !== chatSessionId) {
        return res.status(404).json({ success: false, error: 'WebRTC session not found' });
      }
      if (existingSession.employeeId !== requestEmployeeId) {
        return res.status(403).json({ success: false, error: 'WebRTC session agent mismatch' });
      }
      const session = webrtc.addIceCandidate(webrtcSessionId, from, candidate);
      if (!session) {
        return res.status(404).json({ success: false, error: 'WebRTC session not found' });
      }
      return res.json({
        success: true,
        sessionId: session.sessionId,
        updatedAt: session.updatedAt,
      });
    }
  );

  register('GET',
    routePath('/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId'),
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const chatSessionId = req.params?.sessionId;
      const webrtcSessionId = req.params?.webrtcSessionId;
      const requestEmployeeId =
        toTrimmedString(req.query?.employeeId) ??
        (typeof req.resolvedAgent?.employeeId === 'string' ? req.resolvedAgent.employeeId.trim() : '');

      if (!chatSessionId || !webrtcSessionId || !requestEmployeeId) {
        return res
          .status(400)
          .json({ success: false, error: 'sessionId, webrtcSessionId, and employeeId are required' });
      }
      if (validateSessionOwner && !validateSessionOwner(req, res, chatSessionId)) {
        return;
      }

      const webrtc = getRemoteDesktopWebRtcService();
      const session = webrtc.getSession(webrtcSessionId);
      if (!session || session.chatSessionId !== chatSessionId) {
        return res.status(404).json({ success: false, error: 'WebRTC session not found' });
      }
      if (session.employeeId !== requestEmployeeId) {
        return res.status(403).json({ success: false, error: 'WebRTC session agent mismatch' });
      }

      return res.json({
        success: true,
        sessionId: session.sessionId,
        chatSessionId: session.chatSessionId,
        streamId: session.streamId,
        target: publicSessionTarget(session.target),
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        hasOffer: Boolean(session.offerSdp),
        hasAnswer: Boolean(session.answerSdp),
      });
    }
  );

  register('GET',
    routePath('/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/events'),
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const chatSessionId = req.params?.sessionId;
      const webrtcSessionId = req.params?.webrtcSessionId;
      const requestEmployeeId =
        toTrimmedString(req.query?.employeeId) ??
        (typeof req.resolvedAgent?.employeeId === 'string' ? req.resolvedAgent.employeeId.trim() : '');
      const since = Number.parseInt(String(req.query?.since ?? '0'), 10);
      const requestedWaitMs = Number.parseInt(String(req.query?.waitMs ?? '0'), 10);
      const waitMs = Number.isFinite(requestedWaitMs)
        ? Math.max(0, Math.min(25_000, requestedWaitMs))
        : 0;
      const role = req.query?.role === 'host' ? 'host' : 'viewer';
      if (getRestrictedTeamRole(req) && role !== 'viewer') {
        return res.status(403).json({ error: 'team_role_forbidden' });
      }

      if (!chatSessionId || !webrtcSessionId || !requestEmployeeId) {
        return res
          .status(400)
          .json({ success: false, error: 'sessionId, webrtcSessionId, and employeeId are required' });
      }
      if (validateSessionOwner && !validateSessionOwner(req, res, chatSessionId)) {
        return;
      }

      const webrtc = getRemoteDesktopWebRtcService();
      const cursor = Number.isFinite(since) ? since : 0;
      if (getRestrictedTeamRole(req) && !webrtc.getSession(webrtcSessionId)) {
        return res.status(404).json({ success: false, error: 'WebRTC session not found' });
      }
      if (req.headers.accept?.toLowerCase().includes('text/event-stream')) {
        const session = webrtc.getSession(webrtcSessionId);
        if (!session || session.chatSessionId !== chatSessionId) {
          return res.status(404).json({ success: false, error: 'WebRTC session not found' });
        }
        if (session.employeeId !== requestEmployeeId) {
          return res.status(403).json({ success: false, error: 'WebRTC session agent mismatch' });
        }

        return streamRemoteDesktopSignaling(req, res, webrtc, session, role, cursor);
      }
      const deadline = Date.now() + waitMs;
      let result = webrtc.getEventsSince(webrtcSessionId, cursor, role);
      // Long-poll on session changes; a closed request stops waiting immediately.
      const closed = new AbortController();
      req.once('close', () => closed.abort());
      while (result && result.events.length === 0 && Date.now() < deadline && !closed.signal.aborted) {
        await webrtc.waitForChange(deadline - Date.now(), closed.signal);
        result = webrtc.getEventsSince(webrtcSessionId, cursor, role);
      }
      if (!result || result.session.chatSessionId !== chatSessionId) {
        return res.status(404).json({ success: false, error: 'WebRTC session not found' });
      }
      if (result.session.employeeId !== requestEmployeeId) {
        return res.status(403).json({ success: false, error: 'WebRTC session agent mismatch' });
      }
      return res.json({
        success: true,
        sessionId: result.session.sessionId,
        streamId: result.session.streamId,
        events: result.events,
        updatedAt: result.session.updatedAt,
        session: {
          viewerLastSeenAt: result.session.viewerLastSeenAt,
          hostLastSeenAt: result.session.hostLastSeenAt,
          updatedAt: result.session.updatedAt,
          hasAnswer: Boolean(result.session.answerSdp),
        },
      });
    }
  );

  register('DELETE',
    routePath('/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId'),
    ...middleware,
    async (req: RemoteAccessRequest, res: Response) => {
      const chatSessionId = req.params?.sessionId;
      const webrtcSessionId = req.params?.webrtcSessionId;
      const requestEmployeeId =
        toTrimmedString(req.query?.employeeId) ??
        (typeof req.resolvedAgent?.employeeId === 'string' ? req.resolvedAgent.employeeId.trim() : '');

      if (!chatSessionId || !webrtcSessionId || !requestEmployeeId) {
        return res
          .status(400)
          .json({ success: false, error: 'sessionId, webrtcSessionId, and employeeId are required' });
      }
      if (validateSessionOwner && !validateSessionOwner(req, res, chatSessionId)) {
        return;
      }

      const webrtc = getRemoteDesktopWebRtcService();
      const existingSession = webrtc.getSession(webrtcSessionId);
      // A lost successful deletion response must be safe to retry. An absent
      // signaling session cannot authorize any further input. Existing sessions
      // still require the exact chat and employee binding before deletion.
      if (!existingSession) {
        return res.json({ success: true, sessionId: webrtcSessionId });
      }
      if (existingSession.chatSessionId !== chatSessionId) {
        return res.status(404).json({ success: false, error: 'WebRTC session not found' });
      }
      if (existingSession.employeeId !== requestEmployeeId) {
        return res.status(403).json({ success: false, error: 'WebRTC session agent mismatch' });
      }
      const session = webrtc.deleteSession(webrtcSessionId);
      cancelFileDropTransfers(requestEmployeeId, chatSessionId, webrtcSessionId);
      clearRemoteDesktopInputTargetCache(requestEmployeeId, chatSessionId, webrtcSessionId);
      if (!session || session.chatSessionId !== chatSessionId) {
        return res.status(404).json({ success: false, error: 'WebRTC session not found' });
      }

      const resolvedEmployeeId =
        typeof req.resolvedAgent?.employeeId === 'string' ? req.resolvedAgent.employeeId.trim() : '';
      if (!webrtcSessionId.startsWith('rdw-watch-') && resolvedEmployeeId && session.streamId) {
        try {
          getDesktopService().stopInteractiveCapture({
            employeeId: resolvedEmployeeId,
            sessionId: chatSessionId,
            streamId: session.streamId,
          });
        } catch (error) {
          console.warn(
            `⚠️ [${logPrefix}] Failed to stop interactive capture for closed WebRTC session:`,
            {
              employeeId: resolvedEmployeeId,
              chatSessionId,
              streamId: session.streamId,
              error,
            }
          );
        }
      }

      return res.json({
        success: true,
        sessionId: session.sessionId,
        streamId: session.streamId,
      });
    }
  );
}
