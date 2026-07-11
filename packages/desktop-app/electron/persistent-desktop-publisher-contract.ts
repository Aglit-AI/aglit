import type {
  CloudflareRealtimeManagedDeviceTransportRequest,
  CloudflareRealtimeOrchestrationResponse,
} from '../src/components/chat/live-stream/cloudflareRealtimeSessionApi';
import type { PersistentDesktopPublisherOrchestration } from './persistent-desktop-publisher-lifecycle';

export type PersistentDesktopPublisherStatus = {
  state: 'booted' | 'publishing' | 'ready' | 'reconnecting' | 'failed' | 'closed';
  message?: string;
  publisherSessionId?: string;
  sessionId?: string;
};

export type PersistentDesktopPublisherBridge = {
  onOrchestrate(listener: (request: PersistentDesktopPublisherOrchestration) => void): () => void;
  prepareCapture(request: PersistentDesktopPublisherOrchestration): Promise<void>;
  getManagedDeviceIdentity(): Promise<{ deviceId: string; keyFingerprint: string }>;
  invokeManagedDevice(
    request: CloudflareRealtimeManagedDeviceTransportRequest
  ): Promise<CloudflareRealtimeOrchestrationResponse>;
  discoverOrchestration(request: PersistentDesktopPublisherOrchestration): Promise<{
    sessions: Array<{ sessionId: string; participantRole: 'publisher' | 'viewer' }>;
  }>;
  dispatchInput(
    request: PersistentDesktopPublisherOrchestration,
    packet: { type: string; [key: string]: unknown }
  ): Promise<void>;
  reportStatus(status: PersistentDesktopPublisherStatus): void;
};

export const PERSISTENT_DESKTOP_PUBLISHER_CHANNELS = {
  orchestrate: 'persistent-desktop-publisher:orchestrate',
  prepareCapture: 'persistent-desktop-publisher:prepare-capture',
  identity: 'persistent-desktop-publisher:identity',
  invokeManagedDevice: 'persistent-desktop-publisher:invoke-managed-device',
  discoverOrchestration: 'persistent-desktop-publisher:discover-orchestration',
  dispatchInput: 'persistent-desktop-publisher:dispatch-input',
  status: 'persistent-desktop-publisher:status',
} as const;
