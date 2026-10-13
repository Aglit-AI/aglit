import { requireProviderMediaFanout } from '../../../../shared/remote-media-transport-policy';
import { CloudflareRealtimePublisher } from './cloudflareRealtimePublisher';
import type { CloudflareRealtimePublisherOptions } from './cloudflareRealtimePublisher';
import type { CloudflareRealtimeSource } from './cloudflareRealtimeProtocol';
import type { CloudflareRealtimeScope } from './cloudflareRealtimeProtocol';
import {
  createCloudflareRealtimeSessionApi,
  type CloudflareRealtimeManagedDeviceIdentity,
  type CloudflareRealtimeManagedDeviceTransport,
  createManagedDeviceCloudflareRealtimeInvoker,
} from './cloudflareRealtimeSessionApi';

export type PersistentCloudflareRealtimePublisherStartOptions = Omit<
  CloudflareRealtimePublisherOptions,
  'correlationId'
> & {
  capture: () => Promise<MediaStream>;
  correlationId: string;
};

export type PersistentCloudflareRealtimePublisherLaunchInput = {
  iceServers?: RTCIceServer[];
  managedDeviceIdentity: CloudflareRealtimeManagedDeviceIdentity;
  scope: CloudflareRealtimeScope;
};

export type PersistentCloudflareRealtimePublisherReady = CloudflareRealtimeSource & {
  controlChannels: {
    cursor: 'aglit-remote-desktop-cursor-v1';
    input: 'aglit-remote-desktop-input-v1';
  };
  provider: 'cloudflare-realtime-sfu';
};

let publisher: CloudflareRealtimePublisher | null = null;
let startPromise: Promise<CloudflareRealtimeSource> | null = null;

export const startPersistentCloudflareRealtimePublisher = async (
  options: PersistentCloudflareRealtimePublisherStartOptions
): Promise<CloudflareRealtimeSource> => {
  requireProviderMediaFanout();
  if (startPromise) {
    return startPromise;
  }
  if (publisher) {
    throw new Error('Persistent Cloudflare Realtime publisher is already running');
  }
  startPromise = options
    .capture()
    .then(async capture => {
      const nextPublisher = new CloudflareRealtimePublisher(options);
      const source = await nextPublisher.connect(capture);
      publisher = nextPublisher;
      return source;
    })
    .finally(() => {
      startPromise = null;
    });
  return startPromise;
};

export const bootstrapPersistentCloudflareRealtimePublisher = async (input: {
  capture: () => Promise<MediaStream>;
  launch: PersistentCloudflareRealtimePublisherLaunchInput;
  managedDeviceTransport: CloudflareRealtimeManagedDeviceTransport;
  onInput: CloudflareRealtimePublisherOptions['onInput'];
  onDisconnectDiagnostic?: CloudflareRealtimePublisherOptions['onDisconnectDiagnostic'];
  onPublished?: CloudflareRealtimePublisherOptions['onPublished'];
  onStateChange?: CloudflareRealtimePublisherOptions['onStateChange'];
}): Promise<PersistentCloudflareRealtimePublisherReady> => {
  requireProviderMediaFanout();
  const { launch } = input;
  if (
    launch.managedDeviceIdentity.deviceId !== launch.scope.deviceId ||
    !launch.managedDeviceIdentity.keyFingerprint.trim()
  ) {
    throw new Error('Managed-device identity does not match the publisher device scope');
  }
  const source = await startPersistentCloudflareRealtimePublisher({
    api: createCloudflareRealtimeSessionApi({
      iceServers: launch.iceServers,
      invoke: createManagedDeviceCloudflareRealtimeInvoker({
        identity: launch.managedDeviceIdentity,
        transport: input.managedDeviceTransport,
      }),
      role: 'publisher',
      scope: launch.scope,
    }),
    capture: input.capture,
    correlationId: `publisher:${launch.scope.deviceId}:${launch.scope.streamId}`,
    onInput: input.onInput,
    onDisconnectDiagnostic: input.onDisconnectDiagnostic,
    onPublished: input.onPublished,
    onStateChange: input.onStateChange,
  });
  return {
    ...source,
    controlChannels: {
      cursor: 'aglit-remote-desktop-cursor-v1',
      input: 'aglit-remote-desktop-input-v1',
    },
    provider: 'cloudflare-realtime-sfu',
  };
};

export const attachPersistentCloudflareRealtimeViewerInput = async (
  viewerSessionId: string,
  sourceDataChannelId?: number
): Promise<void> => {
  if (!publisher) {
    throw new Error('Persistent Cloudflare Realtime publisher is not running');
  }
  await publisher.attachViewerInput(viewerSessionId, sourceDataChannelId);
};

export const hasPersistentCloudflareRealtimeViewerInput = (viewerSessionId: string): boolean =>
  publisher?.hasViewerInput(viewerSessionId) === true;

export const collectPersistentCloudflareRealtimeMediaStats = async (): Promise<
  Record<string, string | number | boolean | null>
> => publisher?.collectMediaStats() ?? {};

export const listPersistentCloudflareRealtimeViewerInputs = (): string[] => {
  publisher?.pruneViewerInputs(new Set());
  return publisher?.listAttachedViewerInputs() ?? [];
};

export const listLivePersistentCloudflareRealtimeViewerInputs = (): string[] =>
  publisher?.listLiveViewerInputs() ?? [];

export const detachPersistentCloudflareRealtimeViewerInput = (viewerSessionId: string): void => {
  publisher?.detachViewerInput(viewerSessionId);
};

export const prunePersistentCloudflareRealtimeViewerInputs = (
  activeViewerSessionIds: ReadonlySet<string>
): string[] => publisher?.pruneViewerInputs(activeViewerSessionIds) ?? [];

export const replacePersistentCloudflareRealtimeCapture = async (
  capture: MediaStream
): Promise<void> => {
  if (!publisher) {
    throw new Error('Persistent Cloudflare Realtime publisher is not running');
  }
  await publisher.replaceCapture(capture);
};

export const stopPersistentCloudflareRealtimePublisher = async (): Promise<void> => {
  const current = publisher;
  publisher = null;
  await current?.close();
};
