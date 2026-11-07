import { container, inject, singleton } from 'tsyringe';
import { StreamStateRepository as RuntimeStreamStateRepository, type StreamStateRepositoryOptions } from '@aglit-ai/runtime-api/node/streams/stream-state-repository';
import { LiveStreamEventStore as RuntimeLiveStreamEventStore } from '@aglit-ai/runtime-api/node/streams/live-stream-event-store';
import { APP_SCHEME } from '@aglit-ai/runtime-api/node/conversations/app-scheme';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { getCanonicalSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import type { RemoteAccessService } from '../services/remote/remote-access-service';
export type * from '@aglit-ai/runtime-api/node/streams/stream-state-repository';
export type * from '@aglit-ai/runtime-api/node/streams/live-stream-event-store';

@singleton()
export class StreamStateRepository extends RuntimeStreamStateRepository {
  constructor(@inject('StorageManager') storage: FileStorageManager, options: StreamStateRepositoryOptions = {}) {
    super(storage, {
      appScheme: APP_SCHEME,
      remoteSnapshots: () => container.isRegistered('RemoteAccessService')
        ? container.resolve<RemoteAccessService>('RemoteAccessService') : null,
    }, options);
  }
}

@singleton()
export class LiveStreamEventStore extends RuntimeLiveStreamEventStore {
  constructor(@inject('StorageManager') storage: FileStorageManager) {
    super((sessionId, options) => getCanonicalSessionPath(storage, sessionId, options));
  }
}
