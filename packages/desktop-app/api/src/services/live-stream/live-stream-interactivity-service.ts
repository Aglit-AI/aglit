import { inject, injectable } from 'tsyringe';

import { BrowserService } from '../core/browser-service';
import { DesktopCapturerService } from '../core/desktop-capturer-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { DesktopService } from '../tool/first-party-providers/desktop/desktop-service';
import { LiveStreamStateService } from './live-stream-state-service';
import { SessionReplayService } from './session-replay-service';
import { FrameThrottleState } from '../provider-invocation/execution/utils/stream-throttle';
import { InvocationStreamRegistry } from '../provider-invocation/execution/handlers/stream-registry';
import { createBrowserStreamController } from '../provider-invocation/execution/handlers/browser-stream-controller';
import { createDesktopStreamController } from '../provider-invocation/execution/handlers/desktop-stream-controller';
import { createAppStreamController } from '../provider-invocation/execution/handlers/app-stream-controller';

export interface LiveStreamSessionInteractivity {
  streamRegistry: InvocationStreamRegistry;
  browser: ReturnType<typeof createBrowserStreamController>;
  desktop: ReturnType<typeof createDesktopStreamController>;
  app: ReturnType<typeof createAppStreamController>;
  markTerminalStreamEnabled: (sessionId: string, streamId: string) => boolean;
  markTerminalStreamDisabled: (sessionId: string, streamId: string) => boolean;
}

interface CreateSessionInteractivityParams {
  sessionId: string;
  agentId?: string;
  browserService?: BrowserService;
  desktopCapturerService?: DesktopCapturerService;
  desktopService?: DesktopService;
  liveStreamStateService: LiveStreamStateService;
  sessionReplayService: SessionReplayService;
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
  safeWrite: (event: Record<string, unknown>) => void;
}

@injectable()
export class LiveStreamInteractivityService {
  constructor(@inject(SessionReplayService) private readonly sessionReplayService: SessionReplayService) {}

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
      sessionReplayService,
      storageManager,
      browserFrameThrottle,
      desktopFrameThrottle,
      clearFrameThrottle,
      enqueueFrameEmission,
      safeWrite,
    } = params;

    const streamRegistry = new InvocationStreamRegistry();

    const browserController = createBrowserStreamController({
      sessionId,
      streamRegistry,
      browserService,
      browserFrameThrottle,
      clearFrameThrottle,
      enqueueFrameEmission,
      safeWrite,
    });

    const desktopController = createDesktopStreamController({
      sessionId,
      agentId,
      streamRegistry,
      desktopCapturerService,
      desktopService,
      browserService,
      liveStreamStateService,
      sessionReplayService,
      storageManager,
      desktopFrameThrottle,
      clearFrameThrottle,
      enqueueFrameEmission,
      safeWrite,
    });

    const appController = createAppStreamController({
      sessionId,
      agentId,
      streamRegistry,
      desktopCapturerService,
      desktopService,
      browserService,
      liveStreamStateService,
      sessionReplayService,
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
      markTerminalStreamEnabled: (targetSessionId: string, streamId: string) =>
        streamRegistry.markTerminalStreamEnabled(targetSessionId, streamId),
      markTerminalStreamDisabled: (targetSessionId: string, streamId: string) =>
        streamRegistry.markTerminalStreamDisabled(targetSessionId, streamId),
    };
  }
}
