import type {
  CloudflareRealtimeManagedDeviceTransportRequest,
  CloudflareRealtimeOrchestrationResponse,
} from '../src/components/chat/live-stream/cloudflareRealtimeSessionApi';
import type { PersistentDesktopPublisherOrchestration } from './persistent-desktop-publisher-lifecycle';
import type { CloudflareRealtimeDisconnectDiagnostic } from '../src/components/chat/live-stream/cloudflareRealtimeProtocol';

export type PersistentDesktopPublisherStatus = {
  state: 'booted' | 'publishing' | 'ready' | 'reconnecting' | 'failed' | 'closed';
  message?: string;
  publisherSessionId?: string;
  sessionId?: string;
  viewerSessionId?: string;
  disconnectDiagnostic?: CloudflareRealtimeDisconnectDiagnostic;
};

export type PersistentDesktopPublisherBridge = {
  onOrchestrate(listener: (request: PersistentDesktopPublisherOrchestration) => void): () => void;
  onSuspend(listener: () => void): () => void;
  prepareCapture(request: PersistentDesktopPublisherOrchestration): Promise<void>;
  getManagedDeviceIdentity(): Promise<{ deviceId: string; keyFingerprint: string }>;
  invokeManagedDevice(
    request: CloudflareRealtimeManagedDeviceTransportRequest
  ): Promise<CloudflareRealtimeOrchestrationResponse>;
  discoverOrchestration(request: PersistentDesktopPublisherOrchestration): Promise<{
    sessions: Array<{
      sessionId: string;
      participantRole: 'publisher' | 'viewer';
      dataChannels?: Array<{
        dataChannelName?: string;
        id?: number;
        location?: 'local' | 'remote';
      }>;
    }>;
  }>;
  dispatchInput(
    request: PersistentDesktopPublisherOrchestration,
    packet: { type: string; [key: string]: unknown }
  ): Promise<void>;
  reportStatus(status: PersistentDesktopPublisherStatus): void;
};

export const PERSISTENT_DESKTOP_PUBLISHER_CHANNELS = {
  orchestrate: 'persistent-desktop-publisher:orchestrate',
  suspend: 'persistent-desktop-publisher:suspend',
  prepareCapture: 'persistent-desktop-publisher:prepare-capture',
  identity: 'persistent-desktop-publisher:identity',
  invokeManagedDevice: 'persistent-desktop-publisher:invoke-managed-device',
  discoverOrchestration: 'persistent-desktop-publisher:discover-orchestration',
  dispatchInput: 'persistent-desktop-publisher:dispatch-input',
  status: 'persistent-desktop-publisher:status',
} as const;
