import { inject, injectable } from 'tsyringe';

import { BrowserService } from '../core/browser-service';
import { DesktopCapturerService } from '../core/desktop-capturer-service';
import { DesktopService } from '../core/desktop-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { createAppStreamController } from '../provider/handlers/app-stream-controller';
import { createBrowserStreamController } from '../provider/handlers/browser-stream-controller';
import { createDesktopStreamController } from '../provider/handlers/desktop-stream-controller';
import { InvocationStreamRegistry } from '../provider/handlers/stream-registry';
import { FrameThrottleState } from '../provider/utils/stream-throttle';
import { StreamStateRepository } from './stream-state-repository';
import { LiveStreamControllerService } from './live-stream-controller-service';

export interface LiveStreamSessionInteractivity {
  streamRegistry: InvocationStreamRegistry;
  browser: ReturnType<typeof createBrowserStreamController>;
  desktop: ReturnType<typeof createDesktopStreamController>;
  app: ReturnType<typeof createAppStreamController>;
}

interface CreateSessionInteractivityParams {
  sessionId: string;
  agentId: string;
  browserService?: BrowserService;
  desktopCapturerService?: DesktopCapturerService;
  desktopService?: DesktopService;
  liveStreamStateService: StreamStateRepository;
  storageManager: FileStorageManager;
  browserFrameThrottle: Map<string, FrameThrottleState>;
  desktopFrameThrottle: Map<string, FrameThrottleState>;
  clearFrameThrottle: (map: Map<string, FrameThrottleState>, sessionKey: string) => void;
  enqueueFrameEmission: (
    map: Map<string, FrameThrottleState>,
    sessionKey: string,
    interval: number,
    emit: () => void
  ) => void;
  safeWrite: (event: Record<string, unknown>, options?: { skipDispatch?: boolean }) => void;
  streamControllerService?: LiveStreamControllerService;
}

@injectable()
export class LiveStreamInteractivityService {
  constructor(
    @inject(LiveStreamControllerService)
    private readonly defaultLiveStreamControllerService: LiveStreamControllerService
  ) {}

  createSessionInteractivity(
    params: CreateSessionInteractivityParams
  ): LiveStreamSessionInteractivity {
    const {
      sessionId,
      agentId,
      browserService,
      desktopCapturerService,
      desktopService,
      liveStreamStateService,
      storageManager,
      browserFrameThrottle,
      desktopFrameThrottle,
      clearFrameThrottle,
      enqueueFrameEmission,
      safeWrite,
      streamControllerService = this.defaultLiveStreamControllerService,
    } = params;

    const streamRegistry = new InvocationStreamRegistry();

    const browserController = createBrowserStreamController({
      agentId,
      sessionId,
      streamRegistry,
      browserService,
      liveStreamStateService,
      streamControllerService,
      browserFrameThrottle,
      clearFrameThrottle,
      enqueueFrameEmission,
      safeWrite,
    });

    const desktopController = createDesktopStreamController({
      agentId,
      sessionId,
      streamRegistry,
      desktopCapturerService,
      desktopService,
      browserService,
      liveStreamStateService,
      streamControllerService,
      storageManager,
      desktopFrameThrottle,
      clearFrameThrottle,
      enqueueFrameEmission,
      safeWrite,
    });

    const appController = createAppStreamController({
      agentId,
      sessionId,
      streamRegistry,
      desktopCapturerService,
      desktopService,
      browserService,
      liveStreamStateService,
      streamControllerService,
      storageManager,
      desktopFrameThrottle,
      clearFrameThrottle,
      enqueueFrameEmission,
      safeWrite,
    });

    return {
      streamRegistry,
      browser: browserController,
      desktop: desktopController,
      app: appController,
    };
  }
}
