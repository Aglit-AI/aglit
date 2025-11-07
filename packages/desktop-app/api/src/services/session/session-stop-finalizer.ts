import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';

import type { BrowserService } from '../core/browser-service';
import type { DesktopCapturerService } from '../core/desktop-capturer-service';
import type { DesktopService } from '../tool/first-party-providers/desktop/desktop-service';
import type { TerminalService } from '../core/terminal-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { SessionReplayService } from '../live-stream/session-replay-service';
import type { LiveStreamEventStore } from '../live-stream/live-stream-event-store';
import {
  cleanupProviderInvocationsForSession,
  removePersistedInvocationsForSession,
} from './session-orchestrator-service';

export interface SessionStopFinalizerOptions {
  sessionId: string;
  agentId?: string | null;
  reason: string;
  status?: 'stopped' | 'ended' | 'not_running' | 'failed';
  timestamp?: number;
  cleanupPersistedInvocations?: boolean;
  recordLiveStreamEvent?: boolean;
  cleanupRegistry?: boolean | 'force';
  cleanupRegistryDelayMs?: number;
}

export interface SessionStopFinalizerDependencies {
  sessionReplayService: SessionReplayService;
  liveStreamEventStore: LiveStreamEventStore;
  storageManager: FileStorageManager;
  browserService?: BrowserService;
  desktopService?: DesktopService;
  desktopCapturerService?: DesktopCapturerService;
  terminalService?: TerminalService;
}

export type SessionStopFinalizer = (options: SessionStopFinalizerOptions) => Promise<void>;

export const createSessionStopFinalizer = (
  deps: SessionStopFinalizerDependencies
): SessionStopFinalizer => {
  const {
    sessionReplayService,
    liveStreamEventStore,
    storageManager,
    browserService,
    desktopService,
    desktopCapturerService,
    terminalService,
  } = deps;

  const inflightFinalizations = new Map<string, Promise<void>>();

  return async (options: SessionStopFinalizerOptions) => {
    const {
      sessionId,
      agentId,
      reason,
      status = 'ended',
      timestamp = Date.now(),
      cleanupPersistedInvocations = true,
      recordLiveStreamEvent = true,
      cleanupRegistry = cleanupPersistedInvocations,
      cleanupRegistryDelayMs,
    } = options;

    if (!sessionId) {
      return;
    }

    const existing = inflightFinalizations.get(sessionId);
    if (existing) {
      await existing;
      return;
    }

    const finalizePromise = (async () => {
      if (cleanupPersistedInvocations) {
        try {
          removePersistedInvocationsForSession(sessionId);
        } catch (error) {
          console.warn(
            `⚠️ [SessionStopFinalizer] Failed to remove persisted invocations for ${sessionId}:`,
            error
          );
        }
      }

      if (recordLiveStreamEvent && agentId) {
        const stopEvent: LiveStreamEvent = {
          type: 'session_stop',
          streamId: sessionId,
          streamName: 'Session',
          status: status === 'ended' ? 'ended' : 'stopped',
          timestamp,
        } as LiveStreamEvent;
        try {
          await liveStreamEventStore.appendEvent(agentId, sessionId, stopEvent);
        } catch (error) {
          console.warn(
            `⚠️ [SessionStopFinalizer] Failed to append session_stop to event store for ${sessionId}:`,
            error
          );
        }
      }

      try {
        await sessionReplayService.finalizeSessionBeforeCancel({
          sessionId,
          agentId: agentId ?? undefined,
          browserService,
          desktopService,
          desktopCapturerService,
          terminalService,
          storageManager,
        });
      } catch (error) {
        console.warn(
          `⚠️ [SessionStopFinalizer] Failed to finalize session replay for ${sessionId}:`,
          error
        );
      } finally {
        if (cleanupRegistry !== false) {
          cleanupProviderInvocationsForSession(sessionId, {
            persist: false,
            force: cleanupRegistry === 'force',
            delayMs: cleanupRegistryDelayMs,
            reason,
          });
        }
      }
    })()
      .catch(error => {
        console.warn(`⚠️ [SessionStopFinalizer] Unexpected error for ${sessionId}:`, error);
      })
      .finally(() => {
        inflightFinalizations.delete(sessionId);
      });

    inflightFinalizations.set(sessionId, finalizePromise);
    await finalizePromise;
  };
};
