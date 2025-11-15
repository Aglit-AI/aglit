import * as fs from 'fs';
import * as path from 'path';
import { container, inject, injectable } from 'tsyringe';

import type { LiveStreamEvent, LiveStreamMedia } from '@aglit-ai/types/dist/live-stream-types';

import type { StreamInteractionDefinition } from '../../types/stream-interaction-types';
import { StreamStateRepository, SnapshotRecordingInfo } from './stream-state-repository';
import { LiveStreamEventStore } from './live-stream-event-store';
import {
  broadcastToSubscribers,
  getActiveProviderInvocations,
  getProviderInvocationEntry,
  notifyActiveSessionsChanged,
} from '../session/session-orchestrator-service';
import { buildReplaySnapshot } from '../../streams/replay-snapshot';
import type { BuildReplaySnapshotResult } from '../../streams/replay-snapshot';
import type { BrowserService } from '../core/browser-service';
import { DesktopService } from '../core/desktop-service';
import type { DesktopCapturerService } from '../core/desktop-capturer-service';
import type { TerminalService } from '../core/terminal-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { sanitizeStreamId } from '../../utils/stream-snapshot-utils';
import type { RemoteAccessService } from '../remote/remote-access-service';
import { createBrowserStreamController } from '../provider/handlers/browser-stream-controller';
import type { BrowserStreamController } from '../provider/handlers/browser-stream-controller';
import { createDesktopStreamController } from '../provider/handlers/desktop-stream-controller';
import type { DesktopStreamController } from '../provider/handlers/desktop-stream-controller';
import { createAppStreamController } from '../provider/handlers/app-stream-controller';
import type { AppStreamController } from '../provider/handlers/app-stream-controller';
import { InvocationStreamRegistry } from '../provider/handlers/stream-registry';
import { FrameThrottleState } from '../provider/utils/stream-throttle';

type StreamStatus = 'running' | 'ended' | 'error';

export type ManagedStreamType = 'browser' | 'desktop' | 'app' | 'terminal';
export type ReplayStreamType =
  | 'browser'
  | 'app'
  | 'desktop'
  | 'terminal'
  | 'image_annotation'
  | 'other';

export interface ReplaySnapshotOptions {
  agentId: string;
  sessionId: string;
  streamId: string;
  streamType: ReplayStreamType;
  title: string;
  status?: StreamStatus;
  existingMedia?: Record<string, unknown> | null;
  statusMessage?: string | null;
  timestampMs?: number;
  turnIndex?: number | null;
}

export interface FinalizeSessionBeforeCancelOptions {
  sessionId: string;
  agentId?: string;
  browserService?: BrowserService;
  desktopService?: DesktopService;
  desktopCapturerService?: DesktopCapturerService;
  terminalService?: TerminalService;
  storageManager: FileStorageManager;
}

export interface StreamControllerContext {
  agentId: string;
  sessionId: string;
  streamId: string;
  streamType: ManagedStreamType;
}

export interface StreamSnapshotPayload {
  title?: string;
  status?: StreamStatus;
  updatedAt?: number;
  media?: LiveStreamMedia;
  interaction?: StreamInteractionDefinition | null;
  recording?: SnapshotRecordingInfo | null;
  recordingPath?: string;
  thumbnailPath?: string;
  url?: string;
}

export interface StreamController {
  readonly type: ManagedStreamType;
  persistSnapshot(context: StreamControllerContext, payload: StreamSnapshotPayload): Promise<void>;
}

export interface SessionStreamControllers {
  streamRegistry: InvocationStreamRegistry;
  browser: BrowserStreamController;
  desktop: DesktopStreamController;
  app: AppStreamController;
}

abstract class BaseStreamController implements StreamController {
  abstract readonly type: ManagedStreamType;

  constructor(protected readonly stateService: StreamStateRepository) {}

  async persistSnapshot(
    context: StreamControllerContext,
    payload: StreamSnapshotPayload
  ): Promise<void> {
    const normalizedPayload: StreamSnapshotPayload = {
      ...payload,
      recordingPath: payload.recordingPath ?? undefined,
      thumbnailPath: payload.thumbnailPath ?? undefined,
    };

    await this.stateService.persistLiveStreamSnapshot(
      context.agentId,
      context.sessionId,
      context.streamId,
      {
        streamType: this.type,
        ...normalizedPayload,
      }
    );
  }
}

class BrowserStreamMetadataController extends BaseStreamController {
  readonly type: ManagedStreamType = 'browser';
}

class DesktopStreamMetadataController extends BaseStreamController {
  readonly type: ManagedStreamType = 'desktop';
}

class AppStreamMetadataController extends BaseStreamController {
  readonly type: ManagedStreamType = 'app';
}

class TerminalStreamMetadataController extends BaseStreamController {
  readonly type: ManagedStreamType = 'terminal';
}

interface AnnotateParams {
  agentId?: string | null;
  sessionId?: string | null;
  streamId?: string | null;
  streamType: ManagedStreamType;
  toolResult: { _meta?: Record<string, unknown> };
}

interface PersistParams {
  agentId?: string | null;
  sessionId?: string | null;
  streamId?: string | null;
  streamType: ManagedStreamType;
  snapshot: StreamSnapshotPayload;
}

@injectable()
export class LiveStreamControllerService {
  private static readonly MAX_TERMINAL_SNAPSHOT_CHARS = 200_000;

  private readonly controllers = new Map<ManagedStreamType, StreamController>();
  private readonly turnCache = new Map<
    string,
    { mtime: number; turns: Array<{ timestamp: number }> }
  >();
  private readonly finalizedSessions = new Set<string>();
  private readonly placeholderPreparedSessions = new Set<string>();
  private readonly placeholderPreparationPromises = new Map<string, Promise<void>>();
  private readonly backgroundFinalizationJobs = new Map<string, Promise<void>>();
  private readonly browserFrameThrottle = new Map<string, FrameThrottleState>();
  private readonly desktopFrameThrottle = new Map<string, FrameThrottleState>();

  constructor(
    @inject(StreamStateRepository)
    private readonly streamStateRepository: StreamStateRepository,
    @inject(LiveStreamEventStore)
    private readonly liveStreamEventStore: LiveStreamEventStore,
    @inject('StorageManager') private readonly storageManager: FileStorageManager
  ) {
    this.registerController(new BrowserStreamMetadataController(this.streamStateRepository));
    this.registerController(new DesktopStreamMetadataController(this.streamStateRepository));
    this.registerController(new AppStreamMetadataController(this.streamStateRepository));
    this.registerController(new TerminalStreamMetadataController(this.streamStateRepository));
  }

  registerController(controller: StreamController): void {
    this.controllers.set(controller.type, controller);
  }

  createSessionStreamControllers(params: {
    agentId: string;
    sessionId: string;
    safeWrite: (event: Record<string, unknown>) => void;
    browserService?: BrowserService;
    desktopService?: DesktopService;
    desktopCapturerService?: DesktopCapturerService;
  }): SessionStreamControllers {
    const {
      agentId,
      sessionId,
      safeWrite,
      browserService,
      desktopService,
      desktopCapturerService,
    } = params;

    const streamRegistry = new InvocationStreamRegistry();

    const browser = createBrowserStreamController({
      agentId,
      sessionId,
      streamRegistry,
      browserService,
      liveStreamStateService: this.streamStateRepository,
      streamControllerService: this,
      browserFrameThrottle: this.browserFrameThrottle,
      clearFrameThrottle: this.clearFrameThrottle.bind(this),
      enqueueFrameEmission: this.enqueueFrameEmission.bind(this),
      safeWrite,
    });

    const desktop = createDesktopStreamController({
      agentId,
      sessionId,
      streamRegistry,
      desktopCapturerService,
      desktopService,
      browserService,
      liveStreamStateService: this.streamStateRepository,
      streamControllerService: this,
      storageManager: this.storageManager,
      desktopFrameThrottle: this.desktopFrameThrottle,
      clearFrameThrottle: this.clearFrameThrottle.bind(this),
      enqueueFrameEmission: this.enqueueFrameEmission.bind(this),
      safeWrite,
    });

    const app = createAppStreamController({
      agentId,
      sessionId,
      streamRegistry,
      desktopCapturerService,
      desktopService,
      browserService,
      liveStreamStateService: this.streamStateRepository,
      streamControllerService: this,
      storageManager: this.storageManager,
      desktopFrameThrottle: this.desktopFrameThrottle,
      clearFrameThrottle: this.clearFrameThrottle.bind(this),
      enqueueFrameEmission: this.enqueueFrameEmission.bind(this),
      safeWrite,
    });

    return {
      streamRegistry,
      browser,
      desktop,
      app,
    };
  }

  private clearFrameThrottle(map: Map<string, FrameThrottleState>, sessionKey: string): void {
    const state = map.get(sessionKey);
    if (!state) {
      return;
    }
    if (state.timeout) {
      clearTimeout(state.timeout);
    }
    map.delete(sessionKey);
  }

  private enqueueFrameEmission(
    map: Map<string, FrameThrottleState>,
    sessionKey: string,
    interval: number,
    emit: () => void | Promise<void>
  ): void {
    const existing = map.get(sessionKey) ?? {
      lastSent: 0,
      pending: null,
      timeout: null,
    };
    map.set(sessionKey, existing);

    const now = Date.now();
    const elapsed = now - existing.lastSent;
    const delay = Math.max(interval - elapsed, 0);

    const schedule = () => {
      if (existing.timeout) {
        return;
      }
      existing.timeout = setTimeout(() => {
        existing.timeout = null;
        const pendingEmit = existing.pending;
        existing.pending = null;
        existing.lastSent = Date.now();
        if (!pendingEmit) {
          return;
        }
        try {
          const result = pendingEmit();
          if (result && typeof (result as Promise<void>).then === 'function') {
            (result as Promise<void>).catch(error => {
              console.error('❌ [LiveStreamControllerService] Error emitting frame:', error);
            });
          }
        } catch (error) {
          console.error('❌ [LiveStreamControllerService] Error emitting frame:', error);
        }
      }, delay);
    };

    existing.pending = emit;
    schedule();
  }

  async publishEvent(
    agentId?: string | null,
    sessionId?: string | null,
    event?: LiveStreamEvent
  ): Promise<void> {
    if (!agentId || !sessionId || !event) {
      console.warn('[LiveStreamControllerService] Missing identifiers for publish', {
        hasAgentId: !!agentId,
        hasSessionId: !!sessionId,
        hasEvent: !!event,
      });
      return;
    }

    if (!agentId || !sessionId) {
      return;
    }

    // Debug logging to detect duplicate publications
    if (event.type === 'terminal_stream_data') {
      const framePreview =
        event.frame && event.frame.length > 0
          ? event.frame.length > 50
            ? event.frame.substring(0, 50) + '...'
            : event.frame
          : '[binary frame omitted]';
      console.log(
        `[LiveStreamControllerService] Publishing ${event.type} for ${event.streamId}: ${JSON.stringify(framePreview)}`
      );
    }

    try {
      await this.liveStreamEventStore.appendEvent(agentId, sessionId, event);
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to append event for ${agentId}/${sessionId}:`,
        error
      );
    }

    try {
      const activeSessions = getActiveProviderInvocations();
      const session = activeSessions.find(s => s.sessionId === sessionId);

      if (event.type === 'terminal_stream_data') {
        console.log(`[LiveStreamControllerService] Looking up session for terminal event:`, {
          sessionId,
          foundSession: !!session,
          sessionStreamId: session?.streamId,
          activeSessionsCount: activeSessions.length,
          activeSessionIds: activeSessions.map(s => ({ sid: s.sessionId, streamId: s.streamId })),
        });
      }

      if (session) {
        const entry = getProviderInvocationEntry(session.streamId);
        const eventPayload = {
          type: 'live_stream_event' as const,
          sessionId,
          agentId,
          event,
        };

        const hasSubscribers = entry?.subscribers && entry.subscribers.size > 0;
        const hasWriteEvent = typeof entry?.writeEvent === 'function';

        if (event.type === 'terminal_stream_data') {
          console.log(`[LiveStreamControllerService] Emitting terminal event:`, {
            streamId: session.streamId,
            subscriberCount: entry?.subscribers?.size ?? 0,
            hasWriteEvent,
            willBroadcast: hasSubscribers ? 'subscribers' : hasWriteEvent ? 'writeEvent' : 'none',
          });
        }

        if (entry?.writeEvent) {
          entry.writeEvent(eventPayload);
        }
        if (hasSubscribers) {
          broadcastToSubscribers(session.streamId, eventPayload);
        }
      }
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to broadcast event for ${agentId}/${sessionId}:`,
        error
      );
    }
  }

  async annotateStreamAction(params: AnnotateParams): Promise<void> {
    const { agentId, sessionId, streamId, streamType, toolResult } = params;
    if (!agentId || !sessionId || !streamId) {
      console.warn('[LiveStreamControllerService] Missing identifiers for annotation', params);
      return;
    }

    await this.annotateLiveStreamWithAction(agentId, sessionId, streamId, toolResult, streamType);
  }

  async persistStreamSnapshot(params: PersistParams): Promise<void> {
    const { agentId, sessionId, streamId, streamType, snapshot } = params;
    if (!agentId || !sessionId || !streamId) {
      console.warn(
        '[LiveStreamControllerService] Missing identifiers for snapshot persistence',
        params
      );
      return;
    }

    const controller = this.controllers.get(streamType);
    if (!controller) {
      console.warn(
        `[LiveStreamControllerService] No controller registered for ${streamType}; snapshot skipped`
      );
      return;
    }

    await controller.persistSnapshot({ agentId, sessionId, streamId, streamType }, snapshot);
  }

  async clearStreamAnnotation(agentId: string, sessionId: string, streamId: string): Promise<void> {
    const state = this.streamStateRepository.loadState(agentId, sessionId);
    const currentStream = state[streamId];

    if (!currentStream) {
      return;
    }

    await this.streamStateRepository.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
      ...currentStream,
      updatedAt: Date.now(),
      media: {
        ...currentStream.media,
        metadata: {
          ...currentStream.media?.metadata,
          statusMessage: undefined,
          lastAction: undefined,
        },
      },
    });
  }

  private async annotateLiveStreamWithAction(
    agentId: string,
    sessionId: string,
    streamId: string,
    toolResult: { _meta?: Record<string, unknown> },
    fallbackStreamType: ManagedStreamType
  ): Promise<void> {
    console.log(
      `[LiveStreamControllerService] annotateLiveStreamWithAction called for streamId: ${streamId}, action: ${toolResult._meta?.action}`
    );

    if (!toolResult._meta?.action) {
      return;
    }

    const actionDescription = this.buildActionDescription(
      String(toolResult._meta.action || fallbackStreamType),
      toolResult._meta
    );
    if (!actionDescription) {
      return;
    }

    const state = this.streamStateRepository.loadState(agentId, sessionId);
    let currentStream = state[streamId];
    const streamExisted = Boolean(currentStream);

    if (!currentStream) {
      console.log(
        `[LiveStreamControllerService] Stream ${streamId} not found; creating metadata placeholder for annotation`
      );

      const inferredStreamType = fallbackStreamType ?? this.inferStreamType(streamId);
      const windowTitle =
        typeof toolResult._meta?.windowTitle === 'string' && toolResult._meta.windowTitle.trim()
          ? toolResult._meta.windowTitle.trim()
          : null;

      currentStream = {
        streamId,
        streamType: inferredStreamType,
        title:
          windowTitle ||
          `${inferredStreamType.charAt(0).toUpperCase() + inferredStreamType.slice(1)} Stream`,
        status: 'running',
        updatedAt: Date.now(),
        recordingPath: null,
        thumbnailPath: null,
        media: {
          kind: 'text',
          text: '',
          metadata: {},
        },
        interaction: null,
        recording: null,
      } as any;
    }

    const currentStatusMessage = currentStream.media?.metadata?.statusMessage;
    if (currentStatusMessage === actionDescription) {
      console.log(`[LiveStreamControllerService] Annotation unchanged, skipping update`);
      return;
    }

    console.log(
      `[LiveStreamControllerService] Updating stream ${streamId} with annotation: ${actionDescription}`
    );

    const now = Date.now();
    const annotationMetadata =
      toolResult._meta?.annotation && typeof toolResult._meta.annotation === 'object'
        ? toolResult._meta.annotation
        : undefined;

    const actionData = {
      type: String(toolResult._meta.action || fallbackStreamType),
      timestamp: now,
      coordinates: this.extractClickCoordinates(toolResult._meta),
      description: actionDescription,
    };

    const existingActions = Array.isArray(currentStream.media?.metadata?.actionHistory)
      ? currentStream.media.metadata.actionHistory
      : [];
    const actionHistory = [...existingActions, actionData].slice(-100);

    console.log(
      `[LiveStreamControllerService] Action history now has ${actionHistory.length} entries. Latest: ${JSON.stringify(actionData)}`
    );

    await this.streamStateRepository.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
      ...currentStream,
      updatedAt: now,
      media: {
        ...currentStream.media,
        metadata: {
          ...currentStream.media?.metadata,
          statusMessage: actionDescription,
          lastAction: actionData,
          actionHistory,
          ...(annotationMetadata ? { annotation: annotationMetadata } : {}),
        },
      },
    });

    console.log(
      `[LiveStreamControllerService] Successfully persisted annotation to disk for streamId: ${streamId}`
    );

    if (!streamExisted && !currentStream.media) {
      return;
    }

    await this.broadcastAnnotationEvent(agentId, sessionId, streamId, currentStream, {
      statusMessage: actionDescription,
      lastAction: actionData,
      actionHistory,
      ...(annotationMetadata ? { annotation: annotationMetadata } : {}),
    });
  }

  private inferStreamType(streamId: string): ManagedStreamType {
    if (streamId.includes(':app_')) {
      return 'app';
    }
    if (streamId.includes(':desktop')) {
      return 'desktop';
    }
    if (streamId.includes(':browser')) {
      return 'browser';
    }
    return 'terminal';
  }

  private buildActionDescription(actionType: string, meta: Record<string, any>): string | null {
    switch (actionType) {
      case 'click': {
        const { x, y, clickType, windowCoordinates } = meta;
        const coords = windowCoordinates
          ? `(${windowCoordinates.x}, ${windowCoordinates.y})`
          : `(${x}, ${y})`;
        const clickLabel =
          clickType === 'double'
            ? 'Double-clicked'
            : clickType === 'right'
              ? 'Right-clicked'
              : 'Clicked';
        const system = windowCoordinates ? ' (window coords)' : '';
        return `${clickLabel} at ${coords}${system}`;
      }
      case 'click_drag': {
        const { startX, startY, endX, endY, windowCoordinates } = meta;
        if (windowCoordinates?.start && windowCoordinates?.end) {
          const { start, end } = windowCoordinates;
          return `Dragged from (${start.x}, ${start.y}) to (${end.x}, ${end.y}) (window coords)`;
        }
        return `Dragged from (${startX}, ${startY}) to (${endX}, ${endY})`;
      }
      case 'type': {
        const { text } = meta;
        if (!text || typeof text !== 'string') {
          return 'Typed text';
        }
        const maxLength = 60;
        const displayText = text.length > maxLength ? `${text.substring(0, maxLength)}...` : text;
        const escapedText = displayText
          .replace(/\r/g, '\\r')
          .replace(/\n/g, '\\n')
          .replace(/\t/g, '\\t');
        return `Typed: "${escapedText}"`;
      }
      case 'keystroke': {
        const { key, modifiers } = meta;
        if (!key) {
          return 'Pressed key';
        }
        const mods =
          modifiers && Array.isArray(modifiers) && modifiers.length > 0
            ? `${modifiers.join('+')}+`
            : '';
        return `Pressed: ${mods}${key}`;
      }
      case 'scroll': {
        const { direction, clicks } = meta ?? {};
        const deltaX = typeof meta?.deltaX === 'number' ? meta.deltaX : undefined;
        const deltaY = typeof meta?.deltaY === 'number' ? meta.deltaY : undefined;

        if (deltaX !== undefined || deltaY !== undefined) {
          const horizontal =
            deltaX !== undefined && deltaY !== undefined
              ? Math.abs(deltaX) >= Math.abs(deltaY)
              : deltaX !== undefined;
          if (horizontal) {
            if (!deltaX) {
              return 'Scrolled horizontally';
            }
            const directionLabel = deltaX > 0 ? 'right' : 'left';
            return `Scrolled ${directionLabel} ${Math.abs(deltaX)}px`;
          }
          if (deltaY === undefined || deltaY === 0) {
            return 'Scrolled vertically';
          }
          const directionLabel = deltaY > 0 ? 'down' : 'up';
          return `Scrolled ${directionLabel} ${Math.abs(deltaY)}px`;
        }

        if (typeof direction === 'string' && direction.trim().length > 0) {
          const amount = clicks ? ` (${clicks} clicks)` : '';
          return `Scrolled ${direction}${amount}`;
        }

        if (clicks) {
          return `Scrolled (${clicks} clicks)`;
        }

        return 'Scrolled page';
      }
      case 'execute_javascript': {
        const { script } = meta;
        if (!script || typeof script !== 'string') {
          return 'Executed JavaScript';
        }
        const firstLine = script.split('\n')[0].trim();
        const maxLength = 50;
        const displayScript =
          firstLine.length > maxLength ? `${firstLine.substring(0, maxLength)}...` : firstLine;
        return `Executed: ${displayScript}`;
      }
      case 'navigate': {
        const { url } = meta;
        if (!url || typeof url !== 'string') {
          return 'Navigated to page';
        }
        const maxLength = 60;
        const displayUrl = url.length > maxLength ? `${url.substring(0, maxLength)}...` : url;
        return `Navigated to: ${displayUrl}`;
      }
      case 'start_recording': {
        const label =
          typeof meta?.desktopStreamLabel === 'string' ? meta.desktopStreamLabel : undefined;
        if (label && label.trim().length > 0) {
          return `Started recording (${label.trim()})`;
        }
        return 'Started recording';
      }
      case 'stop_recording': {
        const duration =
          typeof meta?.durationFormatted === 'string' ? meta.durationFormatted : undefined;
        if (duration) {
          return `Recording saved (${duration})`;
        }
        return 'Recording saved';
      }
      case 'view_app':
      case 'view_application':
      case 'view_desktop':
      case 'view_screens':
      case 'view_browser':
      case 'visual_analysis': {
        const visualTarget =
          typeof meta.visualTarget === 'string' ? meta.visualTarget.toLowerCase() : null;
        const action =
          actionType === 'visual_analysis' ? visualTarget : actionType.replace('view_', '');
        if (action === 'application' || action === 'app') {
          const { appName, windowTitle } = meta;
          if (windowTitle && typeof windowTitle === 'string') {
            return `Visual check: ${windowTitle}`;
          }
          if (appName && typeof appName === 'string') {
            return `Visual check: ${appName}`;
          }
          return 'Visual analysis (app)';
        }
        if (action === 'desktop' || action === 'screens') {
          const { displayId, screenId } = meta;
          if (displayId !== undefined) {
            return `Visual check: desktop display ${displayId}`;
          }
          if (screenId !== undefined) {
            return `Visual check: screen ${screenId}`;
          }
          return 'Visual analysis (desktop)';
        }
        if (action === 'browser') {
          const { url, title } = meta;
          if (url && typeof url === 'string') {
            const maxLength = 60;
            const displayUrl = url.length > maxLength ? `${url.substring(0, maxLength)}...` : url;
            return `Visual check: ${displayUrl}`;
          }
          if (title && typeof title === 'string') {
            return `Visual check: ${title}`;
          }
          return 'Visual analysis (browser)';
        }
        return 'Visual analysis';
      }
      default: {
        const normalized = actionType
          .replace(/^1p_/, '')
          .replace(/_/g, ' ')
          .replace(/\b\w/g, match => match.toUpperCase());
        return normalized || 'Action performed';
      }
    }
  }

  private extractClickCoordinates(meta: Record<string, any>): {
    x: number;
    y: number;
    windowCoordinates?: { x: number; y: number };
    windowBounds?: { x: number; y: number; width: number; height: number };
  } | null {
    const { x, y, windowCoordinates, windowBounds } = meta;

    if (typeof x !== 'number' || typeof y !== 'number') {
      return null;
    }

    return {
      x,
      y,
      windowCoordinates,
      windowBounds,
    };
  }

  private async broadcastAnnotationEvent(
    agentId: string,
    sessionId: string,
    streamId: string,
    streamSnapshot: {
      title?: string;
      status?: string;
      media?: { kind: 'text' | 'image' | 'video'; metadata?: Record<string, unknown> | null };
    },
    metadata: Record<string, unknown>
  ): Promise<void> {
    try {
      const event: LiveStreamEvent = {
        type: 'live_stream_action',
        streamId,
        streamName: streamSnapshot.title || 'Live Stream',
        timestamp: Date.now(),
        status: (streamSnapshot.status as 'running' | 'ended' | 'error') ?? 'running',
        metadata,
      };
      await this.publishEvent(agentId, sessionId, event);
    } catch (error) {
      console.warn(
        '[LiveStreamControllerService] Failed to broadcast live stream annotation event:',
        error
      );
    }
  }

  private async broadcastSnapshotEvent(
    agentId: string,
    sessionId: string,
    streamId: string,
    streamType: ReplayStreamType,
    title: string,
    update: BuildReplaySnapshotResult['update'],
    statusMessage: string | null
  ): Promise<void> {
    if (!agentId || !sessionId || !streamId) {
      return;
    }

    const media = this.snapshotMediaToLiveMedia(update.media, title);
    const eventType = this.resolveEventType(streamType, update.status);
    const timestamp = update.updatedAt ?? Date.now();

    const frame = this.buildStatusFrame(streamType, title, update.status, statusMessage);

    const event: LiveStreamEvent = {
      type: eventType,
      streamId,
      streamName: title,
      frame,
      media,
      timestamp,
    };

    await this.publishEvent(agentId, sessionId, event);
  }

  persistReplaySnapshot(options: ReplaySnapshotOptions) {
    const {
      agentId,
      sessionId,
      streamId,
      streamType,
      title,
      status = 'ended',
      existingMedia,
      statusMessage,
      timestampMs,
      turnIndex: turnIndexOverride,
    } = options;

    const normalizedStreamType = LiveStreamControllerService.normalizeReplayStreamType(streamType);
    const resolvedTimestamp = typeof timestampMs === 'number' ? timestampMs : Date.now();
    const resolvedTurnIndex =
      typeof turnIndexOverride === 'number'
        ? turnIndexOverride
        : this.resolveTurnIndex(agentId, sessionId, resolvedTimestamp);

    const snapshotResult = buildReplaySnapshot({
      streamType: normalizedStreamType,
      title,
      statusWithoutRecording: status,
      statusMessage: statusMessage ?? undefined,
      existingMedia: existingMedia ?? undefined,
      timestampMs: resolvedTimestamp,
      turnIndex: resolvedTurnIndex ?? undefined,
    });

    const currentState = this.streamStateRepository.loadState(agentId, sessionId);
    const currentSnapshot = currentState?.[streamId];
    const currentMediaKind = currentSnapshot?.media?.kind;
    const newMediaKind = snapshotResult.update.media?.kind;

    if (
      currentMediaKind === 'video' &&
      newMediaKind === 'text' &&
      !snapshotResult.update.media?.text?.includes('Unable to generate')
    ) {
      console.warn(
        `⚠️  [LiveStreamControllerService] Preventing regression from video to text for ${streamId}. ` +
          `Current: ${currentMediaKind}, New: ${newMediaKind}. Preserving existing video.`
      );
      return snapshotResult;
    }

    this.streamStateRepository.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
      ...snapshotResult.update,
    });

    void this.broadcastSnapshotEvent(
      agentId,
      sessionId,
      streamId,
      normalizedStreamType,
      title,
      snapshotResult.update,
      statusMessage ?? null
    ).catch(error => {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to broadcast live stream snapshot for ${agentId}/${sessionId}/${streamId}:`,
        error
      );
    });

    if (agentId) {
      const remoteAccessService = this.tryResolveRemoteAccessService();
      if (remoteAccessService) {
        void remoteAccessService.forceFlushPendingMappings(agentId).catch(error => {
          console.debug(
            `ℹ️  [LiveStreamControllerService] Pending remote mapping flush failed for ${agentId}:`,
            error instanceof Error ? error.message : error
          );
        });
      }
    }

    return snapshotResult;
  }

  async finalizeSessionBeforeCancel(options: FinalizeSessionBeforeCancelOptions): Promise<void> {
    const {
      sessionId,
      agentId,
      browserService,
      desktopService,
      desktopCapturerService,
      terminalService,
      storageManager,
    } = options;

    const resolvedAgentId = this.resolveAgentIdForSession(sessionId, agentId, storageManager);

    if (!resolvedAgentId) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Unable to resolve agent for session ${sessionId}; skipping finalization`
      );
      return;
    }

    await this.preparePendingReplaySnapshots(resolvedAgentId, sessionId);

    this.scheduleBackgroundFinalization({
      sessionId,
      agentId: resolvedAgentId,
      browserService,
      desktopService,
      desktopCapturerService,
      terminalService,
      storageManager,
    });
  }

  private async preparePendingReplaySnapshots(agentId: string, sessionId: string): Promise<void> {
    const cacheKey = `${agentId}:${sessionId}`;
    if (this.placeholderPreparedSessions.has(cacheKey)) {
      return;
    }

    const existingPromise = this.placeholderPreparationPromises.get(cacheKey);
    if (existingPromise) {
      await existingPromise;
      return;
    }

    const preparation = (async () => {
      try {
        const state = this.streamStateRepository.loadState(agentId, sessionId);
        let updated = false;

        for (const [streamId, entry] of Object.entries(state)) {
          if (!this.shouldMarkStreamPending(entry)) {
            continue;
          }

          this.markStreamRecordingPending(agentId, sessionId, streamId, entry);
          updated = true;
        }

        if (updated) {
          notifyActiveSessionsChanged();
        }
      } catch (error) {
        console.warn(
          `⚠️ [LiveStreamControllerService] Failed to prepare pending replay snapshots for ${sessionId}:`,
          error
        );
      }
    })().finally(() => {
      this.placeholderPreparationPromises.delete(cacheKey);
      this.placeholderPreparedSessions.add(cacheKey);
    });

    this.placeholderPreparationPromises.set(cacheKey, preparation);
    await preparation;
  }

  private shouldMarkStreamPending(entry: any): boolean {
    if (!entry || typeof entry !== 'object') {
      return false;
    }

    const streamType = typeof entry.streamType === 'string' ? entry.streamType : 'other';
    if (!['browser', 'app', 'desktop'].includes(streamType)) {
      return false;
    }

    const recordingInfo = entry.recording ?? null;
    const hasRecording =
      Boolean(recordingInfo?.current?.src) ||
      (entry.media &&
        typeof entry.media === 'object' &&
        entry.media.kind === 'video' &&
        entry.media.path);

    const metadata =
      entry.media && typeof entry.media === 'object'
        ? ((entry.media as { metadata?: Record<string, unknown> | null }).metadata ?? null)
        : null;

    const alreadyPending =
      recordingInfo?.pending === true ||
      (metadata && (metadata as Record<string, unknown>).recordingPending === true);

    return !hasRecording && !alreadyPending;
  }

  private markStreamRecordingPending(
    agentId: string,
    sessionId: string,
    streamId: string,
    entry: Record<string, any>
  ): void {
    const streamType =
      (typeof entry.streamType === 'string' ? entry.streamType : null) ?? 'desktop';
    const title =
      (typeof entry.title === 'string' && entry.title.trim().length > 0
        ? entry.title.trim()
        : undefined) ?? this.defaultTitleForStream(streamType);

    const existingMedia =
      entry.media && typeof entry.media === 'object'
        ? ({ ...entry.media } as LiveStreamMedia)
        : ({
            kind: 'text',
            label: title,
            text: 'Replay is still rendering. This view will refresh automatically once ready.',
            format: 'plain',
            metadata: {},
          } as LiveStreamMedia);

    const metadata =
      existingMedia && typeof (existingMedia as any).metadata === 'object'
        ? { ...((existingMedia as any).metadata as Record<string, unknown>) }
        : {};
    metadata.recordingPending = true;
    metadata.streamKind = (metadata.streamKind as string | undefined) ?? streamType;

    const desktopService = this.resolveDesktopService();
    const targetCategory = streamType === 'app' ? 'app' : 'desktop';
    const expectedRecordingPath = desktopService
      ? desktopService.generateExpectedRecordingPath(sessionId, agentId, streamId, targetCategory)
      : this.buildSessionAssetUri(agentId, sessionId, [
          targetCategory === 'app' ? 'apps' : 'desktop',
          `${sanitizeStreamId(streamId) || streamId}.webm`,
        ]);
    metadata.recordingPath = expectedRecordingPath;

    (existingMedia as any).metadata = metadata;

    this.streamStateRepository.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
      streamType: streamType as 'browser' | 'app' | 'desktop',
      title,
      status: entry.status ?? 'ended',
      updatedAt: Date.now(),
      media: existingMedia,
      recording: {
        current: entry.recording?.current ?? null,
        history: entry.recording?.history ?? undefined,
        pending: true,
      },
    });
  }

  private defaultTitleForStream(streamType: string): string {
    switch (streamType) {
      case 'browser':
        return 'Browser';
      case 'app':
        return 'App';
      case 'desktop':
        return 'Desktop';
      default:
        return 'Live Stream';
    }
  }

  private scheduleBackgroundFinalization(
    options: FinalizeSessionBeforeCancelOptions & { agentId: string }
  ): void {
    const { sessionId } = options;

    if (this.finalizedSessions.has(sessionId) || this.backgroundFinalizationJobs.has(sessionId)) {
      return;
    }

    const job = this.performFullSessionFinalization(options)
      .catch(error => {
        console.warn(
          `⚠️ [LiveStreamControllerService] Deferred session finalization failed for ${sessionId}:`,
          error
        );
      })
      .finally(() => {
        this.backgroundFinalizationJobs.delete(sessionId);
        this.finalizedSessions.add(sessionId);
      });

    this.backgroundFinalizationJobs.set(sessionId, job);
  }

  private async performFullSessionFinalization(
    options: FinalizeSessionBeforeCancelOptions & { agentId: string }
  ): Promise<void> {
    const {
      sessionId,
      agentId,
      browserService,
      desktopService,
      desktopCapturerService,
      terminalService,
      storageManager,
    } = options;

    console.log(
      `🎬 [LiveStreamControllerService] Starting deferred finalization for session: ${sessionId}`
    );

    if (browserService) {
      try {
        await browserService.finalizeSessionReplay(sessionId, agentId);
        await this.promoteBrowserStreamsToReplay(agentId, sessionId);
      } catch (error) {
        console.warn(
          `⚠️ [LiveStreamControllerService] Failed to finalize browser session ${sessionId}:`,
          error
        );
      }
    }

    try {
      await this.finalizeDesktopStreams(
        agentId,
        sessionId,
        storageManager,
        desktopCapturerService,
        desktopService
      );
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to finalize desktop session ${sessionId}:`,
        error
      );
    }

    if (terminalService) {
      try {
        const terminalIds = terminalService.getTerminalIdsFromStorage(agentId, sessionId);
        console.log(
          `🔍 [LiveStreamControllerService] Found ${terminalIds.length} terminal(s) in storage for session ${sessionId}`
        );
        for (const terminalId of terminalIds) {
          try {
            const backlog = await terminalService.getTerminalBacklogSnapshot(
              terminalId,
              sessionId,
              agentId
            );
            await this.finalizeTerminalStreams(agentId, sessionId, terminalId, backlog);
          } catch (terminalError) {
            console.warn(
              `⚠️ [LiveStreamControllerService] Failed to capture terminal backlog for ${terminalId}:`,
              terminalError
            );
          }
        }
      } catch (error) {
        console.warn(
          `⚠️ [LiveStreamControllerService] Failed to capture terminal backlog for ${sessionId}:`,
          error
        );
      }
    }

    this.finalizeResidualStreams(agentId, sessionId);

    console.log(
      `🔔 [LiveStreamControllerService] Session finalization complete, broadcasting updated state for ${sessionId}`
    );
    notifyActiveSessionsChanged();
  }

  private resolveDesktopService(): DesktopService | null {
    try {
      return container.resolve(DesktopService);
    } catch {
      try {
        return container.resolve<DesktopService>('DesktopService');
      } catch {
        return null;
      }
    }
  }

  private tryResolveRemoteAccessService(): RemoteAccessService | null {
    try {
      if (container.isRegistered('RemoteAccessService')) {
        return container.resolve<RemoteAccessService>('RemoteAccessService');
      }
    } catch (error) {
      console.debug(
        'ℹ️  [LiveStreamControllerService] RemoteAccessService resolution failed:',
        error instanceof Error ? error.message : error
      );
    }
    return null;
  }

  private async promoteBrowserStreamsToReplay(agentId: string, sessionId: string): Promise<void> {
    const state = this.streamStateRepository.loadState(agentId, sessionId);
    const entries = Object.entries(state).filter(([, entry]) => entry.streamType === 'browser');
    if (entries.length === 0) {
      return;
    }

    const statusMessage = 'App closed.';

    for (const [streamId, entry] of entries) {
      const baseTitle =
        (typeof entry?.title === 'string' && entry.title.trim().length > 0
          ? entry.title.trim()
          : undefined) ??
        (entry?.media &&
        typeof entry.media?.label === 'string' &&
        entry.media.label.trim().length > 0
          ? entry.media.label.trim()
          : undefined) ??
        'Browser';

      this.persistReplaySnapshot({
        agentId,
        sessionId,
        streamId,
        streamType: 'browser',
        title: baseTitle,
        status: 'ended',
        statusMessage,
        existingMedia: entry.media,
      });
    }
  }

  private async finalizeDesktopStreams(
    agentId: string,
    sessionId: string,
    storageManager: FileStorageManager,
    desktopCapturerService?: DesktopCapturerService,
    desktopService?: DesktopService
  ): Promise<void> {
    if (desktopCapturerService) {
      try {
        await desktopCapturerService.stopAllCaptures();
      } catch (error) {
        console.warn(
          `⚠️ [LiveStreamControllerService] Failed to stop desktop captures for ${sessionId}:`,
          error
        );
      }
    }

    const state = this.streamStateRepository.loadState(agentId, sessionId);
    const entries = Object.entries(state).filter(([, entry]) => {
      const streamType = entry.streamType;
      return streamType === 'app' || streamType === 'desktop';
    });
    if (entries.length === 0) {
      return;
    }

    for (const [streamId, entry] of entries) {
      const entryStreamType =
        entry.streamType === 'app' || entry.streamType === 'desktop'
          ? (entry.streamType as 'app' | 'desktop')
          : 'desktop';
      const defaultLabel = entryStreamType === 'app' ? 'App Stream' : 'Desktop Stream';
      const statusMessage = 'Desktop stream ended.';
      const existingMedia = entry.media as Record<string, unknown> | null | undefined;

      const hasExistingMedia =
        existingMedia && typeof existingMedia === 'object' && existingMedia !== null;

      let sanitizedExistingMedia: Record<string, unknown> | undefined;
      if (existingMedia && typeof existingMedia === 'object') {
        sanitizedExistingMedia = { ...existingMedia };
        if (
          sanitizedExistingMedia.metadata &&
          typeof sanitizedExistingMedia.metadata === 'object' &&
          sanitizedExistingMedia.metadata !== null
        ) {
          const metadata = {
            ...(sanitizedExistingMedia.metadata as Record<string, unknown>),
          };
          delete metadata.recordingPending;
          sanitizedExistingMedia.metadata = metadata;
        }
      }

      if (!hasExistingMedia) {
        sanitizedExistingMedia = {
          kind: 'text',
          text: statusMessage ?? 'Desktop recording unavailable for this stream.',
          label: entry.title ?? defaultLabel,
          format: 'plain',
          metadata: {
            streamLabel: entry.title ?? defaultLabel,
          },
        };
      }

      const timestampMs = typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now();

      this.persistReplaySnapshot({
        agentId,
        sessionId,
        streamId,
        streamType: entryStreamType,
        title: entry.title ?? defaultLabel,
        status: 'ended',
        statusMessage,
        existingMedia: sanitizedExistingMedia,
        timestampMs,
      });
    }
  }

  private finalizeResidualStreams(agentId: string, sessionId: string): void {
    const state = this.streamStateRepository.loadState(agentId, sessionId);

    for (const [streamId, entry] of Object.entries(state)) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }

      const status = typeof entry.status === 'string' ? (entry.status as StreamStatus) : 'running';
      if (status === 'ended') {
        continue;
      }

      const streamType: ReplayStreamType =
        entry.streamType === 'browser' ||
        entry.streamType === 'app' ||
        entry.streamType === 'desktop' ||
        entry.streamType === 'terminal' ||
        entry.streamType === 'image_annotation'
          ? (entry.streamType as ReplayStreamType)
          : 'other';

      const title =
        typeof entry.title === 'string' && entry.title.trim().length > 0
          ? entry.title.trim()
          : this.defaultTitleForStream(streamType);

      const turnIndex =
        typeof entry.recording?.current?.turnIndex === 'number'
          ? entry.recording.current.turnIndex
          : undefined;

      this.persistReplaySnapshot({
        agentId,
        sessionId,
        streamId,
        streamType,
        title,
        status: 'ended',
        statusMessage:
          status === 'error'
            ? `${title} stream encountered an error and was finalized automatically.`
            : `${title} stream ended without additional frames.`,
        existingMedia: (entry.media as Record<string, unknown> | null | undefined) ?? undefined,
        timestampMs: typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now(),
        turnIndex,
      });
    }
  }

  private async finalizeTerminalStreams(
    agentId: string,
    sessionId: string,
    terminalId: string | undefined,
    backlog: string
  ): Promise<void> {
    const state = this.streamStateRepository.loadState(agentId, sessionId);
    const trimmedTerminalId =
      terminalId && terminalId.trim().length > 0 ? terminalId.trim() : undefined;
    const sanitizedTerminalId = trimmedTerminalId ? sanitizeStreamId(trimmedTerminalId) : null;
    const entries = Object.entries(state).filter(([streamKey, entry]) => {
      if (entry.streamType !== 'terminal') {
        return false;
      }
      if (!terminalId) {
        return true;
      }

      const metadata = (entry.metadata as Record<string, unknown>) ?? {};
      const metaTerminalId =
        (metadata.terminalSessionId as string) ||
        ((metadata.terminal as Record<string, unknown>)?.['terminalSessionId'] as string) ||
        metadata.terminalStreamId;

      if (typeof metaTerminalId === 'string' && metaTerminalId.trim().length > 0) {
        return metaTerminalId.trim() === terminalId;
      }

      return streamKey.split(':').pop() === terminalId;
    });

    if (entries.length === 0) {
      const fallbackStreamId = sanitizedTerminalId || trimmedTerminalId || 'terminal';

      const terminalMetadata: Record<string, unknown> = {
        isTerminalStream: true,
        streamSubtype: 'terminal_log',
      };
      if (trimmedTerminalId) {
        terminalMetadata.terminalSessionId = trimmedTerminalId;
      }
      if (sanitizedTerminalId) {
        terminalMetadata.terminalStreamId = sanitizedTerminalId;
      }

      const fallbackText =
        backlog && backlog.trim().length > 0
          ? this.truncateTerminalBacklog(backlog)
          : 'Terminal exited.';
      const backlogAsset = fallbackText
        ? await this.persistTerminalBacklogAsset(agentId, sessionId, fallbackStreamId, backlog)
        : null;
      if (backlogAsset) {
        terminalMetadata.terminalBacklogPath = backlogAsset.assetUri;
      }

      this.persistReplaySnapshot({
        agentId,
        sessionId,
        streamId: fallbackStreamId,
        streamType: 'terminal',
        title: 'Terminal',
        status: 'ended',
        statusMessage: 'Terminal exited.',
        existingMedia: {
          kind: 'text',
          text: fallbackText,
          label: 'Terminal',
          format: 'ansi',
          metadata: terminalMetadata,
        } as Record<string, unknown>,
      });
      return;
    }

    const statusMessage = 'Terminal exited.';
    const normalizedBacklog = backlog && backlog.trim().length > 0 ? backlog : undefined;

    for (const [streamId, entry] of entries) {
      const existingMedia = entry.media;
      const existingMediaRecord =
        existingMedia && typeof existingMedia === 'object'
          ? (existingMedia as Record<string, unknown>)
          : null;

      const baseMetadata =
        existingMediaRecord &&
        typeof existingMediaRecord.metadata === 'object' &&
        existingMediaRecord.metadata !== null
          ? { ...(existingMediaRecord.metadata as Record<string, unknown>) }
          : {};

      const terminalMetadata: Record<string, unknown> = {
        ...baseMetadata,
        isTerminalStream: true,
        streamSubtype:
          typeof baseMetadata.streamSubtype === 'string'
            ? baseMetadata.streamSubtype
            : 'terminal_log',
      };
      if (trimmedTerminalId) {
        terminalMetadata.terminalSessionId = trimmedTerminalId;
      }
      if (sanitizedTerminalId) {
        terminalMetadata.terminalStreamId = sanitizedTerminalId;
      }

      let combinedMedia: Record<string, unknown> | null = null;
      let backlogAsset: { assetUri: string } | null = null;

      if (normalizedBacklog) {
        backlogAsset = await this.persistTerminalBacklogAsset(
          agentId,
          sessionId,
          streamId,
          normalizedBacklog
        );
        combinedMedia = {
          kind: 'text',
          text: this.truncateTerminalBacklog(normalizedBacklog),
          label: entry.title ?? 'Terminal',
          format:
            typeof existingMediaRecord?.format === 'string'
              ? (existingMediaRecord.format as string)
              : 'ansi',
          metadata: terminalMetadata,
        };
      } else if (existingMediaRecord) {
        combinedMedia = {
          ...existingMediaRecord,
          metadata: terminalMetadata,
        };
      } else {
        combinedMedia = {
          kind: 'text',
          text: statusMessage,
          label: entry.title ?? 'Terminal',
          format: 'ansi',
          metadata: terminalMetadata,
        };
      }

      if (backlogAsset) {
        terminalMetadata.terminalBacklogPath = backlogAsset.assetUri;
      }

      this.persistReplaySnapshot({
        agentId,
        sessionId,
        streamId,
        streamType: 'terminal',
        title: entry.title ?? 'Terminal',
        status: 'ended',
        statusMessage,
        existingMedia: combinedMedia ?? undefined,
      });
    }
  }

  private truncateTerminalBacklog(content: string): string {
    if (!content) {
      return '';
    }
    if (content.length <= LiveStreamControllerService.MAX_TERMINAL_SNAPSHOT_CHARS) {
      return content;
    }
    return content.slice(-LiveStreamControllerService.MAX_TERMINAL_SNAPSHOT_CHARS);
  }

  private async persistTerminalBacklogAsset(
    agentId: string,
    sessionId: string,
    streamId: string,
    backlog: string
  ): Promise<{ assetUri: string }> {
    const trimmed = backlog?.trim();
    if (!trimmed) {
      return { assetUri: '' };
    }

    try {
      const sanitizedStream = sanitizeStreamId(streamId) || 'terminal';
      const relativeDir = path.join('terminal-assets');
      const directory = this.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId, relativeDir],
        { ensureDirectory: true }
      );

      const fileName = `${sanitizedStream}.ansi`;
      const filePath = path.join(directory, fileName);
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      await fs.promises.writeFile(filePath, backlog, 'utf-8');

      const assetUri = this.buildSessionAssetUri(agentId, sessionId, ['terminal-assets', fileName]);
      return { assetUri };
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to persist terminal backlog asset for ${streamId}:`,
        error
      );
      return { assetUri: '' };
    }
  }

  private buildSessionAssetUri(agentId: string, sessionId: string, segments: string[]): string {
    const encodedAgent = encodeURIComponent(agentId);
    const encodedSession = encodeURIComponent(sessionId);
    const encodedSegments = segments.map(segment =>
      encodeURIComponent(segment).replace(/%2F/gi, '/')
    );
    return `/session-assets/${encodedAgent}/${encodedSession}/${encodedSegments.join('/')}`;
  }

  private snapshotMediaToLiveMedia(media: any, title: string): LiveStreamMedia | null {
    if (!media || typeof media !== 'object') {
      return null;
    }

    if ((media.kind === 'video' || media.kind === 'image') && typeof media.path === 'string') {
      return {
        kind: media.kind,
        path: media.path,
        mimeType:
          typeof media.mimeType === 'string'
            ? media.mimeType
            : media.kind === 'video'
              ? 'video/mp4'
              : 'image/png',
        label:
          typeof media.label === 'string' && media.label.trim().length > 0 ? media.label : title,
        metadata:
          media.metadata && typeof media.metadata === 'object'
            ? (media.metadata as Record<string, unknown>)
            : null,
      } as LiveStreamMedia;
    }

    if (media.kind === 'text' && typeof media.text === 'string') {
      return {
        kind: 'text',
        text: media.text,
        label: typeof media.label === 'string' ? media.label : title,
        format: typeof media.format === 'string' ? media.format : 'plain',
        metadata:
          media.metadata && typeof media.metadata === 'object'
            ? (media.metadata as Record<string, unknown>)
            : null,
      } as LiveStreamMedia;
    }

    return null;
  }

  private resolveEventType(streamType: ReplayStreamType, status: StreamStatus): string {
    if (streamType === 'terminal') {
      return 'terminal_stream_stop';
    }

    const base =
      streamType === 'browser'
        ? 'browser_stream'
        : streamType === 'desktop'
          ? 'desktop_stream'
          : streamType === 'app'
            ? 'app_stream'
            : 'live_stream';

    if (status === 'ended') {
      return `${base}_end`;
    }
    if (status === 'error') {
      return `${base}_error`;
    }
    return `${base}_update`;
  }

  private buildStatusFrame(
    streamType: ReplayStreamType,
    title: string,
    status: StreamStatus,
    statusMessage: string | null
  ): string {
    if (streamType === 'terminal') {
      return '';
    }

    if (statusMessage && statusMessage.trim().length > 0) {
      return statusMessage;
    }

    switch (status) {
      case 'ended':
        return `${title} stream ended.`;
      case 'error':
        return `${title} stream encountered an error.`;
      default:
        return `${title} stream update.`;
    }
  }

  private resolveTurnIndex(agentId: string, sessionId: string, timestampMs: number): number | null {
    try {
      const conversationPath = this.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId, 'conversation.jsonl'],
        { ensureDirectory: false }
      );

      if (!fs.existsSync(conversationPath)) {
        return null;
      }

      const stat = fs.statSync(conversationPath);
      const cacheKey = `${agentId}:${sessionId}`;
      let cache = this.turnCache.get(cacheKey);

      if (!cache || cache.mtime !== stat.mtimeMs) {
        const content = fs.readFileSync(conversationPath, 'utf-8');
        const lines = content.split(/\r?\n/).filter(Boolean);
        const turns: Array<{ timestamp: number }> = [];
        let fallbackTimestamp = 0;
        let lastTimestamp = Number.NEGATIVE_INFINITY;

        for (const line of lines) {
          try {
            const entry = JSON.parse(line) as { role?: string; timestamp?: string };
            if (entry.role !== 'user') {
              continue;
            }
            let numericTimestamp = entry.timestamp ? Date.parse(entry.timestamp) : Number.NaN;
            if (!Number.isFinite(numericTimestamp)) {
              if (Number.isFinite(lastTimestamp)) {
                numericTimestamp = lastTimestamp + 1;
              } else {
                numericTimestamp = fallbackTimestamp++;
              }
            }
            lastTimestamp = numericTimestamp;
            turns.push({ timestamp: numericTimestamp });
          } catch {
            continue;
          }
        }

        cache = { mtime: stat.mtimeMs, turns };
        this.turnCache.set(cacheKey, cache);
      }

      if (!cache || cache.turns.length === 0) {
        return null;
      }

      let candidateIndex = -1;
      for (let index = 0; index < cache.turns.length; index++) {
        const turn = cache.turns[index];
        if (turn.timestamp <= timestampMs) {
          candidateIndex = index;
        } else {
          break;
        }
      }

      if (candidateIndex < 0) {
        return 0;
      }
      return candidateIndex;
    } catch (error) {
      console.warn('⚠️ [LiveStreamControllerService] Failed to resolve turn index:', error);
      return null;
    }
  }

  private static normalizeReplayStreamType(streamType: ReplayStreamType): ReplayStreamType {
    switch (streamType) {
      case 'browser':
      case 'app':
      case 'desktop':
      case 'terminal':
      case 'image_annotation':
      case 'other':
        return streamType;
      default:
        return 'other';
    }
  }

  private resolveAgentIdForSession(
    sessionId: string,
    providedAgentId: string | undefined,
    storageManager: FileStorageManager
  ): string | null {
    if (providedAgentId && providedAgentId.trim().length > 0) {
      return providedAgentId.trim();
    }

    try {
      const agentsRoot = storageManager.getFullFilePath(['agents'], { ensureParent: false });
      if (!fs.existsSync(agentsRoot)) {
        return null;
      }

      const entries = fs.readdirSync(agentsRoot).filter(entry => entry && !entry.startsWith('.'));
      for (const entry of entries) {
        const sessionPath = path.join(agentsRoot, entry, 'sessions', sessionId);
        if (fs.existsSync(sessionPath)) {
          return entry;
        }
      }
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to infer agent for session ${sessionId}:`,
        error
      );
    }

    return null;
  }
}
