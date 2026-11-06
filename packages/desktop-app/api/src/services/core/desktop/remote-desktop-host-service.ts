import { singleton } from 'tsyringe';
import { createHash } from 'node:crypto';

import type {
  RemoteDesktopWebRtcSessionTarget,
  RemoteDesktopWebRtcService,
} from './remote-desktop-webrtc-service';

export const REMOTE_DESKTOP_HOST_DEFAULT_SESSION_ID = 'remote-desktop-host';
export const REMOTE_DESKTOP_HOST_DEFAULT_EMPLOYEE_ID = 'root-agent';

/** Routing namespace only. Callers must independently prove the original guest owner. */
export const nativeDesktopSessionId = (deviceId: string, employeeId: string): string =>
  `stream-only-${createHash('sha256').update(JSON.stringify([deviceId, employeeId])).digest('hex')}`;

export type RemoteDesktopHostConnectInput = {
  employeeId?: string | null;
  sessionId?: string | null;
  chatSessionId?: string | null;
  streamId?: string | null;
  target?: RemoteDesktopWebRtcSessionTarget;
};

export type RemoteDesktopHostConnectContext = {
  employeeId: string;
  chatSessionId: string;
  streamId: string;
  target?: RemoteDesktopWebRtcSessionTarget;
  hostReady: boolean;
  hostStartedAt: number;
};

const normalizeId = (value: string | null | undefined): string | null => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed.length > 0 ? trimmed : null;
};

@singleton()
export class RemoteDesktopHostService {
  private readonly startedAt = Date.now();
  private rendererReady = false;

  setRendererReady(ready: boolean): void { this.rendererReady = ready; }


  getDefaultEmployeeId(): string {
    return (
      normalizeId(process.env.AGLIT_REMOTE_DESKTOP_HOST_EMPLOYEE_ID) ??
      REMOTE_DESKTOP_HOST_DEFAULT_EMPLOYEE_ID
    );
  }

  getDefaultSessionId(): string {
    return (
      normalizeId(process.env.AGLIT_REMOTE_DESKTOP_HOST_SESSION_ID) ??
      REMOTE_DESKTOP_HOST_DEFAULT_SESSION_ID
    );
  }

  getDefaultStreamId(target?: RemoteDesktopWebRtcSessionTarget): string {
    if (target?.streamType === 'app' || target?.streamType === 'browser') {
      return normalizeId(target.windowId) ?? normalizeId(target.appId) ?? 'desktop-default';
    }
    if (target?.displayId != null && Number.isFinite(target.displayId)) {
      return `display-${target.displayId}`;
    }
    return normalizeId(target?.windowId) ?? 'desktop-default';
  }

  resolveConnectContext(input: RemoteDesktopHostConnectInput): RemoteDesktopHostConnectContext {
    const target = input.target;
    return {
      employeeId: normalizeId(input.employeeId) ?? this.getDefaultEmployeeId(),
      chatSessionId:
        normalizeId(input.chatSessionId) ??
        normalizeId(input.sessionId) ??
        this.getDefaultSessionId(),
      streamId: normalizeId(input.streamId) ?? this.getDefaultStreamId(target),
      ...(target ? { target } : {}),
      hostReady: this.rendererReady,
      hostStartedAt: this.startedAt,
    };
  }

  getStatus(webrtcService?: RemoteDesktopWebRtcService): {
    success: true;
    online: boolean;
    ready: boolean;
    startedAt: number;
    defaultEmployeeId: string;
    defaultSessionId: string;
    activeSessions?: ReturnType<RemoteDesktopWebRtcService['listActiveSessions']>;
  } {
    return {
      success: true,
      online: true,
      ready: this.rendererReady,
      startedAt: this.startedAt,
      defaultEmployeeId: this.getDefaultEmployeeId(),
      defaultSessionId: this.getDefaultSessionId(),
      ...(webrtcService ? { activeSessions: webrtcService.listActiveSessions() } : {}),
    };
  }
}
