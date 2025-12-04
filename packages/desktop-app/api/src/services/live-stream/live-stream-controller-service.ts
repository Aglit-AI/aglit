/* eslint-disable no-case-declarations */
import * as fs from 'fs';
import * as path from 'path';
import { container, inject, singleton } from 'tsyringe';

import type {
  LiveStream,
  LiveStreamAnnotationRequest,
  LiveStreamController,
  LiveStreamPublishPayload,
  LiveStreamSnapshotPayload,
  LiveStreamSnapshotPersistRequest,
  LiveStreamType,
  ManagedStreamType,
  TerminalFrame,
  WindowIdentity,
} from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS, getDefaultAppName, getStreamTypeFromAppId } from '@aglit-ai/types';

import {
  broadcastToSubscribers,
  getActiveProviderInvocations,
  getProviderInvocationEntry,
  notifyActiveSessionsChanged,
} from '../chat/chat-orchestrator-service';
import type { BrowserService } from '../core/browser/browser-automation-service';
import type { DesktopCapturerService } from '../core/window/desktop-capturer-service';
import { DesktopService } from '../core/desktop-service';
import { WindowManagementService } from '../core/window';
import { FileStorageManager } from '../core/file-storage-manager';
import type { JsDebugService } from '../core/js-debug-service';
import type { TerminalService } from '../core/terminal/terminal-automation-service';
import type { RemoteAccessService } from '../remote/remote-access-service';
import { LiveStreamEventStore } from './live-stream-event-store';
import { StreamSnapshotService } from './stream-snapshot-service';
import { StreamStateRepository } from './stream-state-repository';

type StreamStatus = 'running' | 'ended' | 'error';
import { buildDefaultToolReason } from '../tool/tool-reason';

/**
 * Derive stream identity from streamType when top-level fields are missing.
 * Used as fallback when payload doesn't have appId/appName/windowId/windowName.
 */
const deriveStreamIdentityFromType = (
  streamType: string,
  streamId: string
): { appId: string; appName: string; windowId: string; windowName: string } => {
  switch (streamType) {
    case 'browser':
      return {
        appId: WELL_KNOWN_APP_IDS.BROWSER,
        appName: 'Browser',
        windowId: streamId,
        windowName: 'Browser',
      };
    case 'terminal':
      return {
        appId: WELL_KNOWN_APP_IDS.TERMINAL,
        appName: 'Terminal',
        windowId: streamId,
        windowName: 'Terminal',
      };
    case 'file':
      return {
        appId: WELL_KNOWN_APP_IDS.FILE,
        appName: 'File',
        windowId: streamId,
        windowName: 'File',
      };
    case 'desktop':
      return {
        appId: WELL_KNOWN_APP_IDS.DESKTOP,
        appName: 'Desktop',
        windowId: '1',
        windowName: 'Display #1',
      };
    default:
      // App or unknown type
      return {
        appId: streamType || 'app',
        appName: getDefaultAppName(streamType || 'app'),
        windowId: streamId,
        windowName: getDefaultAppName(streamType || 'app'),
      };
  }
};
export type ReplayStreamType = LiveStreamType;

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

/**
 * Derives a desktop label like "Desktop #1" from metadata if display info is available.
 * Falls back to 'Desktop' if no display info can be extracted.
 */
const deriveDesktopLabelFromMetadata = (metadata: Record<string, unknown> | null): string => {
  if (!metadata) {
    return 'Desktop';
  }

  // Check for explicit label first
  const explicitLabel = metadata['desktopStreamLabel'];
  if (typeof explicitLabel === 'string' && explicitLabel.trim()) {
    return explicitLabel.trim();
  }

  // Try to extract display ID from various sources
  const displayId =
    metadata['displayId'] ??
    metadata['display'] ??
    metadata['screenId'] ??
    (Array.isArray(metadata['desktopStreamDisplayIds']) &&
    (metadata['desktopStreamDisplayIds'] as unknown[]).length > 0
      ? (metadata['desktopStreamDisplayIds'] as unknown[])[0]
      : undefined);

  if (displayId !== undefined && displayId !== null) {
    const numericId =
      typeof displayId === 'number'
        ? displayId
        : typeof displayId === 'string'
          ? parseInt(displayId, 10)
          : null;
    if (numericId !== null && !isNaN(numericId) && numericId > 0) {
      return `Desktop #${numericId}`;
    }
  }

  return 'Desktop';
};

export interface FinalizeSessionBeforeCancelOptions {
  sessionId: string;
  agentId?: string;
  browserService?: BrowserService;
  desktopService?: DesktopService;
  desktopCapturerService?: DesktopCapturerService;
  terminalService?: TerminalService;
  jsDebugService?: JsDebugService;
  storageManager: FileStorageManager;
}

export interface StreamControllerContext {
  agentId: string;
  sessionId: string;
  streamId: string;
  streamType: ManagedStreamType;
}

export type StreamSnapshotPayload = LiveStream;

export interface StreamController {
  readonly type: ManagedStreamType;
  persistSnapshot(context: StreamControllerContext, payload: StreamSnapshotPayload): Promise<void>;
}

abstract class BaseStreamController implements StreamController {
  abstract readonly type: ManagedStreamType;

  constructor(protected readonly stateService: StreamStateRepository) {}

  private buildEvent(
    context: StreamControllerContext,
    payload: StreamSnapshotPayload
  ): StreamSnapshotPayload {
    const timestamp =
      typeof payload.timestamp === 'number' && Number.isFinite(payload.timestamp)
        ? payload.timestamp
        : typeof payload.updatedAt === 'number' && Number.isFinite(payload.updatedAt)
          ? payload.updatedAt
          : Date.now();

    const identity = deriveStreamIdentityFromType(context.streamType, context.streamId);

    return {
      ...payload,
      streamId: context.streamId,
      appId: payload.appId ?? identity.appId,
      appName: payload.appName ?? identity.appName,
      windowId: payload.windowId ?? identity.windowId,
      windowName: payload.windowName ?? identity.windowName,
      type: payload.type ?? context.streamType,
      timestamp,
      updatedAt: payload.updatedAt ?? timestamp,
      createdAt: payload.createdAt ?? timestamp,
    };
  }

  async persistSnapshot(
    context: StreamControllerContext,
    payload: StreamSnapshotPayload
  ): Promise<void> {
    const normalizedPayload = this.buildEvent(context, payload);

    await this.stateService.persistLiveStreamSnapshot(
      context.agentId,
      context.sessionId,
      context.streamId,
      normalizedPayload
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

class FileStreamMetadataController extends BaseStreamController {
  readonly type: ManagedStreamType = 'file';
}

type AnnotateParams = LiveStreamAnnotationRequest;
type PersistParams = LiveStreamSnapshotPersistRequest;

@singleton()
export class LiveStreamControllerService implements LiveStreamController {
  private static readonly MAX_TERMINAL_SNAPSHOT_CHARS = 200_000;

  private readonly controllers = new Map<ManagedStreamType, StreamController>();
  private readonly turnCache = new Map<
    string,
    { mtime: number; turns: Array<{ timestamp: number }> }
  >();
  private readonly finalizedSessions = new Set<string>();
  private readonly backgroundFinalizationJobs = new Map<string, Promise<void>>();

  // Stream tracking
  private readonly streamCreatedAt = new Map<string, number>();

  // Throttle outgoing visual frame broadcasts to prevent flooding frontend
  private readonly lastFrameBroadcastTime = new Map<string, number>();
  private static readonly FRAME_BROADCAST_MIN_MS = 1800; // Default: Broadcast visual frames at most every 1.8s
  private static readonly FRAME_BROADCAST_MIN_MS_INTERACTIVE = 300; // Interactive mode: 300ms for faster feedback
  // Per-stream override for throttle interval (key: agentId/sessionId/streamId, value: intervalMs)
  private readonly frameBroadcastIntervalOverride = new Map<string, number>();

  // Session-level locks to prevent race conditions on state.json writes
  private readonly persistLocks = new Map<string, Promise<void>>();
  private readonly windowManagementService = container.resolve(WindowManagementService);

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
    this.registerController(new FileStreamMetadataController(this.streamStateRepository));
  }

  registerController(controller: StreamController): void {
    this.controllers.set(controller.type, controller);
  }

  /**
   * Set the frame broadcast interval for a specific stream.
   * Use shorter intervals for interactive mode to get faster visual feedback.
   * @param agentId - Agent ID
   * @param sessionId - Session ID
   * @param streamId - Stream ID
   * @param intervalMs - Interval in milliseconds (use null to reset to default)
   */
  setFrameBroadcastInterval(
    agentId: string,
    sessionId: string,
    streamId: string,
    intervalMs: number | null
  ): void {
    const key = `${agentId}/${sessionId}/${streamId}`;
    if (intervalMs === null) {
      this.frameBroadcastIntervalOverride.delete(key);
      console.log(
        `🔄 [LiveStreamControllerService] Reset frame broadcast interval to default for ${key}`
      );
    } else {
      const clampedInterval = Math.max(
        100,
        Math.min(intervalMs, LiveStreamControllerService.FRAME_BROADCAST_MIN_MS)
      );
      this.frameBroadcastIntervalOverride.set(key, clampedInterval);
      console.log(
        `🔄 [LiveStreamControllerService] Set frame broadcast interval to ${clampedInterval}ms for ${key}`
      );
    }
  }

  /**
   * Enable or disable interactive mode for a stream.
   * Interactive mode uses faster frame broadcasts (300ms vs 1800ms default).
   */
  setInteractiveMode(agentId: string, sessionId: string, streamId: string, enabled: boolean): void {
    this.setFrameBroadcastInterval(
      agentId,
      sessionId,
      streamId,
      enabled ? LiveStreamControllerService.FRAME_BROADCAST_MIN_MS_INTERACTIVE : null
    );
  }

  private async resolveWindowIdentity(
    windowId?: string | null,
    agentId?: string | null,
    sessionId?: string | null
  ): Promise<WindowIdentity | null> {
    const trimmed =
      typeof windowId === 'string' && windowId.trim().length > 0 ? windowId.trim() : null;
    if (!trimmed) {
      return null;
    }
    try {
      const identity = await this.windowManagementService.getWindowIdentity(trimmed);
      if (identity) {
        return identity;
      }
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to resolve window identity for ${windowId}:`,
        error
      );
    }
    return null;
  }

  private async populateEventIdentity(event: LiveStreamPublishPayload): Promise<void> {
    const resolvedIdentity = await this.resolveWindowIdentity(
      event.windowId,
      event.agentId,
      event.sessionId
    );
    if (resolvedIdentity) {
      event.appId = resolvedIdentity.appId || event.appId || resolvedIdentity.windowId;
      event.appName = resolvedIdentity.appName || event.appName || 'App';
      event.windowId = resolvedIdentity.windowId || event.windowId || event.streamId;
      event.windowName = resolvedIdentity.windowName || event.windowName || 'Window';
      if (typeof resolvedIdentity.appIcon !== 'undefined') {
        event.appIcon = resolvedIdentity.appIcon;
      }
      return;
    }

    const inferredType =
      event.appId && event.appId.trim().length > 0
        ? getStreamTypeFromAppId(event.appId)
        : event.type && event.type !== ('live_stream_action' as const)
          ? (event.type as string)
          : null;
    const fallbackIdentity = deriveStreamIdentityFromType(
      inferredType ?? 'app',
      event.windowId ?? event.streamId
    );
    event.appId = event.appId ?? fallbackIdentity.appId;
    event.appName = event.appName ?? fallbackIdentity.appName;
    event.windowId = event.windowId ?? fallbackIdentity.windowId;
    event.windowName = event.windowName ?? fallbackIdentity.windowName;
  }

  async publishEvent(
    agentId?: string | null,
    sessionId?: string | null,
    event?: LiveStreamPublishPayload
  ): Promise<void> {
    if (!agentId || !sessionId || !event) {
      console.warn('[LiveStreamControllerService] Missing identifiers for publish', {
        hasAgentId: !!agentId,
        hasSessionId: !!sessionId,
        hasEvent: !!event,
      });
      return;
    }

    const normalizedEvent: LiveStreamPublishPayload = { ...event };
    normalizedEvent.sessionId = sessionId;
    normalizedEvent.agentId = agentId;
    await this.populateEventIdentity(normalizedEvent);

    if (
      !normalizedEvent.appId ||
      !normalizedEvent.appName ||
      !normalizedEvent.windowId ||
      !normalizedEvent.windowName
    ) {
      console.warn(
        '[LiveStreamControllerService] Event missing identity after hydration',
        normalizedEvent
      );
      return;
    }

    const key = `${agentId}:${sessionId}:${normalizedEvent.streamId}`;
    const timestamp =
      typeof normalizedEvent.timestamp === 'number' && Number.isFinite(normalizedEvent.timestamp)
        ? normalizedEvent.timestamp
        : Date.now();
    normalizedEvent.timestamp = timestamp;

    const previousCreatedAt = this.streamCreatedAt.get(key);
    const createdAtCandidate =
      typeof normalizedEvent.createdAt === 'number' && Number.isFinite(normalizedEvent.createdAt)
        ? normalizedEvent.createdAt
        : timestamp;
    const createdAt = previousCreatedAt ?? createdAtCandidate;
    if (!previousCreatedAt) {
      this.streamCreatedAt.set(key, createdAt);
    }
    normalizedEvent.createdAt = createdAt;
    normalizedEvent.updatedAt = timestamp;

    const finalEvent = normalizedEvent as LiveStream;

    // For visual frame events, enforce a minimum broadcast interval to avoid flooding
    // Use per-stream override if available (e.g., interactive mode uses shorter interval)
    const isVisualFrameEvent =
      Array.isArray(finalEvent.frames) &&
      finalEvent.frames.length > 0 &&
      finalEvent.frames[0]?.type === 'visual';
    const streamKey = `${agentId}/${sessionId}/${finalEvent.streamId}`;
    const broadcastIntervalMs =
      this.frameBroadcastIntervalOverride.get(streamKey) ??
      LiveStreamControllerService.FRAME_BROADCAST_MIN_MS;
    const canBroadcastFrame =
      !isVisualFrameEvent ||
      timestamp - (this.lastFrameBroadcastTime.get(key) ?? 0) >= broadcastIntervalMs;

    // Normalize the deprecated type field so downstream persistence can infer the stream type
    // when callers forget to set event.type explicitly. The canonical source of truth is appId.
    const normalizeManagedStreamType = (
      value: LiveStreamType | string | null | undefined
    ): ManagedStreamType | null => {
      switch (value) {
        case 'browser':
        case 'desktop':
        case 'app':
        case 'terminal':
        case 'file':
          return value;
        default:
          return null;
      }
    };

    const inferredTypeFromAppId = normalizeManagedStreamType(
      finalEvent.appId ? getStreamTypeFromAppId(finalEvent.appId) : null
    );
    finalEvent.type =
      (finalEvent.type as ManagedStreamType | undefined) ?? inferredTypeFromAppId ?? undefined;

    // Debug logging to detect duplicate publications
    if (finalEvent.type === 'terminal') {
      const framePreview =
        finalEvent.frame && finalEvent.frame.length > 0
          ? finalEvent.frame.length > 50
            ? finalEvent.frame.substring(0, 50) + '...'
            : finalEvent.frame
          : '[binary frame omitted]';
      verboseLog(
        `[LiveStreamControllerService] Publishing ${finalEvent.type} for ${finalEvent.streamId}: ${JSON.stringify(framePreview)}`
      );
    }

    try {
      await this.liveStreamEventStore.appendEvent(agentId, sessionId, finalEvent);
      if (finalEvent.status === 'ended' || finalEvent.status === 'error') {
        this.streamCreatedAt.delete(key);
        this.lastFrameBroadcastTime.delete(key);
      }
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to append event for ${agentId}/${sessionId}:`,
        error
      );
    }

    // Persist stream content immediately (with throttling to prevent excessive writes)
    if (finalEvent.streamId) {
      // Determine stream type; prefer appId (canonical), fall back to type for legacy callers
      const streamType: ManagedStreamType | null =
        normalizeManagedStreamType(finalEvent.appId ? getStreamTypeFromAppId(finalEvent.appId) : null) ??
        (finalEvent.type === 'live_stream_action'
          ? this.inferStreamType(finalEvent.streamId)
          : null) ??
        normalizeManagedStreamType(finalEvent.type as LiveStreamType | string | undefined);

      if (streamType === 'terminal') {
        await this.persistTerminalBacklogContinuously(agentId, sessionId, finalEvent.streamId);
      }
    }

    try {
      const activeSessions = getActiveProviderInvocations();
      const session = activeSessions.find(s => s.sessionId === sessionId);

      // if (event.type === 'terminal_stream_data') {
      //   console.log(`[LiveStreamControllerService] Looking up session for terminal event:`, {
      //     sessionId,
      //     foundSession: !!session,
      //     sessionStreamId: session?.streamId,
      //     activeSessionsCount: activeSessions.length,
      //     activeSessionIds: activeSessions.map(s => ({ sid: s.sessionId, streamId: s.streamId })),
      //   });
      // }

      if (session) {
        const entry = getProviderInvocationEntry(session.streamId);
        const eventPayload = {
          type: 'live_stream_event' as const,
          sessionId,
          agentId,
          event: finalEvent,
        };

        const hasSubscribers = entry?.subscribers && entry.subscribers.size > 0;

        // if (event.type === 'terminal_stream_data') {
        //   console.log(`[LiveStreamControllerService] Emitting terminal event:`, {
        //     streamId: session.streamId,
        //     subscriberCount: entry?.subscribers?.size ?? 0,
        //     hasWriteEvent,
        //     willBroadcast: hasSubscribers ? 'subscribers' : hasWriteEvent ? 'writeEvent' : 'none',
        //   });
        // }

        if (canBroadcastFrame) {
          if (entry?.writeEvent) {
            entry.writeEvent(eventPayload);
          }
          if (hasSubscribers) {
            broadcastToSubscribers(session.streamId, eventPayload);
          }
          if (isVisualFrameEvent) {
            this.lastFrameBroadcastTime.set(key, timestamp);
          }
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
    console.log('[LiveStreamControllerService] annotateStreamAction called', {
      agentId,
      sessionId,
      streamId,
      streamType,
      hasToolResult: !!toolResult,
      action: toolResult?._meta?.action,
      toolReason: toolResult?._meta?.toolReason,
    });
    if (!agentId || !sessionId || !streamId) {
      console.warn('[LiveStreamControllerService] Missing identifiers for annotation', params);
      return;
    }

    await this.annotateLiveStreamWithAction(agentId, sessionId, streamId, toolResult, streamType);
  }

  private normalizeReason(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private extractActionReason(toolResult: {
    _meta?: Record<string, unknown>;
    metadata?: unknown;
  }): string | null {
    if (!toolResult) {
      return null;
    }
    const metaRecord = toolResult._meta ?? {};
    const metadataRecord =
      toolResult && typeof toolResult === 'object' && 'metadata' in toolResult
        ? ((toolResult as { metadata?: Record<string, unknown> }).metadata ?? null)
        : null;

    // Only check toolReason - this is the standardized field name
    const reasonCandidates: Array<unknown> = [
      metaRecord.toolReason,
      (metaRecord.metadata as Record<string, unknown> | undefined)?.toolReason,
      metadataRecord && metadataRecord.toolReason,
    ];

    for (const candidate of reasonCandidates) {
      const normalized = this.normalizeReason(candidate);
      if (normalized) {
        return normalized;
      }
    }
    return null;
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

    const normalizedSnapshot: LiveStreamSnapshotPayload = { ...snapshot };
    normalizedSnapshot.sessionId = sessionId;
    normalizedSnapshot.agentId = agentId;
    await this.populateEventIdentity(normalizedSnapshot);

    if (
      !normalizedSnapshot.appId ||
      !normalizedSnapshot.appName ||
      !normalizedSnapshot.windowId ||
      !normalizedSnapshot.windowName
    ) {
      console.warn(
        '[LiveStreamControllerService] Snapshot missing identity after hydration',
        normalizedSnapshot
      );
      return;
    }

    const snapshotTimestamp =
      typeof normalizedSnapshot.timestamp === 'number' &&
      Number.isFinite(normalizedSnapshot.timestamp)
        ? normalizedSnapshot.timestamp
        : Date.now();
    normalizedSnapshot.timestamp = snapshotTimestamp;
    normalizedSnapshot.updatedAt =
      typeof normalizedSnapshot.updatedAt === 'number' &&
      Number.isFinite(normalizedSnapshot.updatedAt)
        ? normalizedSnapshot.updatedAt
        : snapshotTimestamp;
    normalizedSnapshot.createdAt =
      typeof normalizedSnapshot.createdAt === 'number' &&
      Number.isFinite(normalizedSnapshot.createdAt)
        ? normalizedSnapshot.createdAt
        : snapshotTimestamp;
    const finalSnapshot = normalizedSnapshot as LiveStream;

    const controller = this.controllers.get(streamType);
    if (!controller) {
      console.warn(
        `[LiveStreamControllerService] No controller registered for ${streamType}; snapshot skipped`
      );
      return;
    }

    await controller.persistSnapshot({ agentId, sessionId, streamId, streamType }, finalSnapshot);
  }

  async clearStreamAnnotation(agentId: string, sessionId: string, streamId: string): Promise<void> {
    const state = this.streamStateRepository.loadState(agentId, sessionId);
    const currentStream = state[streamId];

    if (!currentStream || !currentStream.appId) {
      console.warn(
        `[LiveStreamControllerService] Cannot clear annotation - stream not found or missing appId: ${streamId}`
      );
      return;
    }

    const now = Date.now();
    await this.streamStateRepository.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
      streamId,
      sessionId,
      agentId,
      appId: currentStream.appId,
      appName: currentStream.appName ?? 'Stream',
      windowId: currentStream.windowId ?? streamId,
      windowName: currentStream.windowName ?? 'Stream',
      timestamp: now,
      status: currentStream.status,
      updatedAt: now,
      // Preserve existing frames
      frames: currentStream.frames,
    });
  }

  /**
   * Get live stream state for a session.
   * This returns the in-memory state, ensuring up-to-date data even before disk flush.
   * For historical sessions, also discovers frame files from disk for visual streams.
   */
  getStreamState(agentId: string, sessionId: string): Record<string, any> {
    return this.streamStateRepository.loadStateWithFrames(agentId, sessionId);
  }

  /**
   * Resolve the canonical browser frame source path.
   * We standardize on the on-disk browser folder name including the "browser-" prefix.
   */
  private resolveBrowserFrameSourcePath(
    agentId: string,
    sessionId: string,
    streamId: string
  ): string | null {
    const parts = streamId.split(':');
    // Expect streamId format: sessionId:browser:sanitizedBrowserId (e.g., uuid, not browser-uuid)
    if (parts.length < 3 || parts[1] !== 'browser') {
      return null; // Not a browser stream ID format we expect
    }
    const sanitizedBrowserId = parts[2]; // This is the UUID part (e.g., 0123-abcd)

    // The BrowserService's session folder path is constructed with 'browser-UUID'
    const normalizedBrowserId = `browser-${sanitizedBrowserId}`;

    return this.storageManager.getFullFilePath(
      [
        'agents',
        agentId,
        'sessions',
        sessionId,
        'browsers',
        normalizedBrowserId, // Use the consistently normalized ID
        'live-stream',
        'browser',
        streamId,
      ],
      { ensureDirectory: false }
    );
  }

  /**
   * Persist terminal backlog immediately.
   * Writes the terminal backlog to .ansi file.
   * Uses session-level lock to prevent race conditions on state.json writes.
   */
  private async persistTerminalBacklogContinuously(
    agentId: string,
    sessionId: string,
    streamId: string
  ): Promise<void> {
    // Session-level lock to prevent concurrent state.json writes
    const sessionKey = `${agentId}:${sessionId}`;

    // Wait for any in-progress persistence operations on this session
    const previousLock = this.persistLocks.get(sessionKey) ?? Promise.resolve();

    // Create new lock by chaining to previous
    const currentLock = previousLock.then(() =>
      this._persistTerminalBacklogContinuouslyImpl(agentId, sessionId, streamId)
    );

    // Update lock map
    this.persistLocks.set(sessionKey, currentLock);

    // Cleanup after completion
    currentLock.finally(() => {
      if (this.persistLocks.get(sessionKey) === currentLock) {
        this.persistLocks.delete(sessionKey);
      }
    });

    // Wait for this operation to complete
    await currentLock;
  }

  /**
   * Implementation of terminal backlog persistence.
   * Called by persistTerminalBacklogContinuously with session lock held.
   */
  private async _persistTerminalBacklogContinuouslyImpl(
    agentId: string,
    sessionId: string,
    streamId: string
  ): Promise<void> {
    try {
      const terminalService = container.resolve<TerminalService>('TerminalService');

      // Extract raw terminal ID from stream state
      // streamId is sanitized (terminal_uuid), but storage expects raw format (terminal-uuid)
      const state = this.streamStateRepository.loadState(agentId, sessionId);
      const currentStream = state[streamId];
      const rawTerminalId =
        currentStream?.windowId || // windowId stores the terminal ID
        terminalService.normalizeTerminalId(streamId); // Fallback: convert sanitized to raw

      // console.log(
      //   `🔍 [LiveStreamControllerService] Terminal backlog persistence for ${streamId}:`,
      //   { rawTerminalId, streamId }
      // );

      const terminalLookupId = rawTerminalId || terminalService.normalizeTerminalId(streamId);
      let backlog =
        terminalLookupId && terminalService.getLiveTerminalBacklogForPersistence(terminalLookupId);
      if (!backlog || backlog.length === 0) {
        backlog = await terminalService.getTerminalBacklogSnapshot(
          terminalLookupId ?? streamId,
          sessionId,
          agentId
        );
      }

      if (!backlog || backlog.length === 0) {
        return;
      }

      const truncatedBacklog = this.truncateTerminalBacklog(backlog);

      // Determine backlog file path
      const backlogFilename = `${streamId}.ansi`;
      const backlogPath = this.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId, 'terminal-assets', backlogFilename],
        { ensureParent: true } // Only ensure parent directory, not the file itself
      );

      // Write backlog to file
      fs.writeFileSync(backlogPath, backlog, 'utf-8');

      // Update stream state with backlog as a terminal frame
      const updatedState = this.streamStateRepository.loadState(agentId, sessionId);
      const streamToUpdate = updatedState[streamId];

      if (streamToUpdate) {
        if (!streamToUpdate.appId) {
          console.warn(
            `[LiveStreamControllerService] Cannot update terminal backlog - missing appId: ${streamId}`
          );
          return;
        }

        const now = Date.now();
        // Create terminal frame with the backlog text
        const terminalFrame: TerminalFrame = {
          type: 'terminal',
          text: truncatedBacklog,
          format: 'ansi',
          timestamp: now,
        };

        await this.streamStateRepository.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
          streamId,
          sessionId,
          agentId,
          appId: streamToUpdate.appId,
          appName: streamToUpdate.appName ?? 'Terminal',
          windowId: streamToUpdate.windowId ?? streamId,
          windowName: streamToUpdate.windowName ?? 'Terminal',
          timestamp: now,
          status: streamToUpdate.status,
          updatedAt: now,
          // Terminal frames replace rather than accumulate
          frames: [terminalFrame],
        });
      }
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to persist terminal backlog continuously for ${streamId}:`,
        error
      );
    }
  }

  private buildTerminalBacklogPath(agentId: string, sessionId: string, streamId: string): string {
    return `/session-assets/${agentId}/${sessionId}/terminal-assets/${streamId}.ansi`;
  }

  private async annotateLiveStreamWithAction(
    agentId: string,
    sessionId: string,
    streamId: string,
    toolResult: { _meta?: Record<string, unknown> },
    fallbackStreamType: ManagedStreamType
  ): Promise<void> {
    if (!toolResult._meta?.action) {
      console.log(
        '[LiveStreamControllerService] annotateLiveStreamWithAction - no action in _meta, skipping'
      );
      return;
    }

    const actionDescription = this.buildActionDescription(
      String(toolResult._meta.action || fallbackStreamType),
      toolResult._meta
    );
    console.log('[LiveStreamControllerService] annotateLiveStreamWithAction', {
      action: toolResult._meta.action,
      actionDescription,
      toolReason: toolResult._meta?.toolReason,
    });
    if (!actionDescription) {
      console.log(
        '[LiveStreamControllerService] annotateLiveStreamWithAction - no actionDescription, skipping'
      );
      return;
    }
    const actionReason = this.extractActionReason(toolResult);

    const state = this.streamStateRepository.loadState(agentId, sessionId);
    let resolvedStreamId = streamId;
    let currentStream = state[resolvedStreamId];

    if (!currentStream) {
      const reusedStreamId = this.findMatchingStreamFromMetadata(
        state,
        fallbackStreamType,
        toolResult._meta
      );
      if (reusedStreamId && state[reusedStreamId]) {
        verboseLog(
          `[LiveStreamControllerService] Reusing stream ${reusedStreamId} for ${streamId} annotation`
        );
        resolvedStreamId = reusedStreamId;
        currentStream = state[reusedStreamId];
      }
    }

    const streamExisted = Boolean(currentStream);

    if (!currentStream) {
      verboseLog(
        `[LiveStreamControllerService] Stream ${resolvedStreamId} not found; creating metadata placeholder for annotation`
      );

      const inferredStreamType = fallbackStreamType ?? this.inferStreamType(resolvedStreamId);
      const windowTitle =
        typeof toolResult._meta?.windowTitle === 'string' && toolResult._meta.windowTitle.trim()
          ? toolResult._meta.windowTitle.trim()
          : null;

      // Create placeholder stream with empty frames array
      currentStream = {
        streamId: resolvedStreamId,
        streamType: inferredStreamType,
        title:
          windowTitle ||
          `${inferredStreamType.charAt(0).toUpperCase() + inferredStreamType.slice(1)} Stream`,
        status: 'running',
        updatedAt: Date.now(),
        recordingPath: null,
        thumbnailPath: null,
        // Empty frames array - frames will be populated as they arrive
        frames: [],
        interaction: null,
        recording: null,
      } as any;

      // Persist placeholder immediately so future updates have a streamType
      this.streamStateRepository.updateStream(agentId, sessionId, resolvedStreamId, currentStream);
    }

    // Skip duplicate annotations - check last annotation's toolReason
    const lastAnnotation = currentStream.annotations?.[currentStream.annotations.length - 1];
    if (lastAnnotation?.toolReason === actionReason) {
      return;
    }

    const now = Date.now();
    const annotationMetadata =
      toolResult._meta?.annotation && typeof toolResult._meta.annotation === 'object'
        ? toolResult._meta.annotation
        : undefined;

    const actionType = String(toolResult._meta.action || fallbackStreamType);
    const isScrollAction = actionType === 'scroll';
    const isUserInitiated = toolResult._meta?.source === 'user';

    // Skip annotation entirely for user-initiated scrolls (from interactive mode)
    if (isScrollAction && isUserInitiated) {
      verboseLog(
        `[LiveStreamControllerService] Skipping annotation for user-initiated scroll on ${resolvedStreamId}`
      );
      return;
    }

    // Build the annotation object
    const coordinates = this.extractClickCoordinates(toolResult._meta);
    const isClickAction = ['click', 'double_click', 'right_click'].includes(actionType);

    // Capitalize first letter of tool reason
    const rawReason = actionReason || actionDescription;
    const capitalizedReason =
      rawReason && rawReason.length > 0
        ? rawReason.charAt(0).toUpperCase() + rawReason.slice(1)
        : rawReason;

    const annotation: any = {
      timestamp: now,
      toolReason: capitalizedReason,
      action: actionType,
      toolId: toolResult._meta?.toolId || toolResult._meta?.toolName || undefined,
      toolDisplayName: toolResult._meta?.toolDisplayName || undefined,
      executionId: toolResult._meta?.executionId || undefined,
    };

    // Add coordinates for click actions
    if (isClickAction && coordinates) {
      annotation.coordinates = coordinates;
    }

    // Get existing annotations list
    const existingAnnotations = Array.isArray((currentStream as any).annotations)
      ? ((currentStream as any).annotations as any[])
      : [];
    const annotations = [...existingAnnotations, annotation].slice(-100); // Keep last 100

    // Derive streamType from appId if not present (appId is the new canonical identifier)
    const resolvedStreamType: ManagedStreamType =
      currentStream.streamType ||
      (currentStream.appId ? getStreamTypeFromAppId(currentStream.appId) : null) ||
      fallbackStreamType;

    const updatePayload: any = {
      updatedAt: now,
      annotations, // New annotations list
    };

    // Update stream state with new annotation
    console.log('[LiveStreamControllerService] Saving annotation', {
      streamId: resolvedStreamId,
      annotationCount: annotations.length,
      latestAnnotation: annotation,
    });
    this.streamStateRepository.updateStream(agentId, sessionId, resolvedStreamId, updatePayload);

    if (!streamExisted) {
      console.log('[LiveStreamControllerService] Stream did not exist, not broadcasting');
      return;
    }

    // Only broadcast annotation event for non-scroll actions
    // Scroll actions are too noisy and hide meaningful user actions
    if (!isScrollAction) {
      await this.broadcastAnnotationEvent(
        agentId,
        sessionId,
        resolvedStreamId,
        resolvedStreamType,
        currentStream,
        { annotations } // Pass the annotations list
      );
    }
  }

  private findMatchingStreamFromMetadata(
    state: Record<string, any>,
    fallbackStreamType: ManagedStreamType,
    metadata?: Record<string, unknown>
  ): string | null {
    if (!metadata) {
      return null;
    }
    if (fallbackStreamType !== 'app' && fallbackStreamType !== 'desktop') {
      return null;
    }

    const bundleCandidates = this.extractBundleIdentifiers(metadata);
    if (bundleCandidates.length === 0) {
      return null;
    }

    const bundleSet = new Set(bundleCandidates);
    const windowCandidates = this.extractWindowIdentifiers(metadata);
    const windowSet = new Set(windowCandidates);
    const requireWindowMatch = windowSet.size > 0;

    let bestMatch: { streamId: string; score: number; updatedAt: number } | null = null;

    for (const [candidateId, entry] of Object.entries(state)) {
      // Derive streamType from appId if not present
      const entryStreamType =
        entry?.streamType || (entry?.appId ? getStreamTypeFromAppId(entry.appId) : null);
      if (!entry || entryStreamType !== fallbackStreamType) {
        continue;
      }

      const entryMetadata = this.resolveStreamMetadata(entry);
      if (!entryMetadata) {
        continue;
      }

      const entryBundles = this.extractBundleIdentifiers(entryMetadata);
      if (!entryBundles.some(bundle => bundleSet.has(bundle))) {
        continue;
      }

      const entryWindows = this.extractWindowIdentifiers(entryMetadata);
      const hasWindowMatch =
        windowSet.size > 0 && entryWindows.some(windowId => windowSet.has(windowId));

      if (requireWindowMatch && !hasWindowMatch) {
        continue;
      }

      const score = hasWindowMatch ? 2 : 1;
      const updatedAt = typeof entry.updatedAt === 'number' ? entry.updatedAt : 0;

      if (
        !bestMatch ||
        score > bestMatch.score ||
        (score === bestMatch.score && updatedAt > bestMatch.updatedAt)
      ) {
        bestMatch = { streamId: candidateId, score, updatedAt };
      }
    }

    return bestMatch?.streamId ?? null;
  }

  private resolveStreamMetadata(
    entry: Record<string, any> | null | undefined
  ): Record<string, any> | null {
    if (!entry) {
      return null;
    }
    // Stream identity fields are now stored directly on the entry
    return {
      windowId: entry.windowId,
      windowName: entry.windowName,
      appId: entry.appId,
      appName: entry.appName,
    };
  }

  private extractBundleIdentifiers(record?: Record<string, unknown> | null): string[] {
    if (!record) {
      return [];
    }
    const candidateKeys = [
      'desktopAppleBundleId',
      'bundleId',
      'bundleID',
      'appBundleId',
      'applicationBundleId',
      'appIdentifier',
      'applicationIdentifier',
    ];
    const bundles = new Set<string>();
    for (const key of candidateKeys) {
      const value = (record as Record<string, unknown>)[key];
      const normalized = this.normalizeBundleId(value);
      if (normalized) {
        bundles.add(normalized);
      }
    }
    return Array.from(bundles);
  }

  private normalizeBundleId(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed.toLowerCase() : null;
  }

  private extractWindowIdentifiers(record?: Record<string, unknown> | null): string[] {
    if (!record) {
      return [];
    }

    const values: unknown[] = [];
    const directKeys = ['windowId', 'windowIdentifier', 'windowSessionId', 'windowName'];
    for (const key of directKeys) {
      if (key in record) {
        values.push((record as Record<string, unknown>)[key]);
      }
    }

    const windowField = (record as Record<string, unknown>).window;
    if (typeof windowField === 'string' || typeof windowField === 'number') {
      values.push(windowField);
    } else if (windowField && typeof windowField === 'object') {
      const windowRecord = windowField as Record<string, unknown>;
      values.push(windowRecord.id, windowRecord.windowId);
    }

    const resolved = new Set<string>();
    for (const candidate of values) {
      for (const normalized of this.normalizeWindowIdentifier(candidate)) {
        resolved.add(normalized);
      }
    }
    return Array.from(resolved);
  }

  private normalizeWindowIdentifier(value: unknown): string[] {
    const result = new Set<string>();
    if (typeof value === 'number' && Number.isFinite(value)) {
      const normalized = String(Math.trunc(value));
      result.add(normalized);
      result.add(`window:${normalized}:0`);
      return Array.from(result);
    }

    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) {
        return [];
      }
      result.add(trimmed);
      const match = trimmed.match(/window:(\d+)/i);
      if (match) {
        result.add(match[1]);
      } else if (/^\d+$/.test(trimmed)) {
        result.add(`window:${trimmed}:0`);
      }
    }

    return Array.from(result);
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
    return buildDefaultToolReason(actionType, meta) || null;
  }

  private extractClickCoordinates(meta: Record<string, any>): {
    x: number;
    y: number;
    windowCoordinates?: { x: number; y: number };
    windowBounds?: { x: number; y: number; width: number; height: number };
  } | null {
    const { x, y, windowCoordinates, windowBounds } = meta;
    const viewport = meta?.pageOverview?.page?.viewport;
    const viewportBounds =
      viewport && typeof viewport.width === 'number' && typeof viewport.height === 'number'
        ? { x: 0, y: 0, width: viewport.width, height: viewport.height }
        : null;

    if (typeof x !== 'number' || typeof y !== 'number') {
      return null;
    }

    return {
      x,
      y,
      windowCoordinates,
      windowBounds: windowBounds ?? viewportBounds ?? undefined,
    };
  }

  private async broadcastAnnotationEvent(
    agentId: string,
    sessionId: string,
    streamId: string,
    streamType: string,
    streamSnapshot: LiveStream | null | undefined,
    payload: { annotations: any[] }
  ): Promise<void> {
    try {
      const identity = deriveStreamIdentityFromType(streamType, streamId);
      const snapshotStatus =
        streamSnapshot?.status === 'ended'
          ? 'ended'
          : streamSnapshot?.status === 'error'
            ? 'error'
            : streamSnapshot?.status === 'running'
              ? 'running'
              : undefined;
      const event: LiveStream = {
        streamId,
        sessionId,
        agentId,
        appId: streamSnapshot?.appId ?? identity.appId,
        appName: streamSnapshot?.appName ?? identity.appName,
        windowId: streamSnapshot?.windowId ?? identity.windowId,
        windowName: streamSnapshot?.windowName ?? identity.windowName,
        appIcon: typeof streamSnapshot?.appIcon !== 'undefined' ? streamSnapshot?.appIcon : undefined,
        timestamp: Date.now(),
        status: snapshotStatus ?? 'running',
        annotations: payload.annotations,
      };
      await this.publishEvent(agentId, sessionId, event);
    } catch (error) {
      console.warn(
        '[LiveStreamControllerService] Failed to broadcast live stream annotation event:',
        error
      );
    }
  }

  async finalizeSessionBeforeCancel(options: FinalizeSessionBeforeCancelOptions): Promise<void> {
    const {
      sessionId,
      agentId,
      browserService,
      desktopService,
      desktopCapturerService,
      terminalService,
      jsDebugService,
      storageManager,
    } = options;

    const resolvedAgentId = this.resolveAgentIdForSession(sessionId, agentId, storageManager);

    if (!resolvedAgentId) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Unable to resolve agent for session ${sessionId}; skipping finalization`
      );
      return;
    }

    // Run finalization synchronously to ensure it completes before terminal/browser sessions are closed
    await this.performFullSessionFinalization({
      sessionId,
      agentId: resolvedAgentId,
      browserService,
      desktopService,
      desktopCapturerService,
      terminalService,
      jsDebugService,
      storageManager,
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
      jsDebugService,
    } = options;

    // Skip if already finalized
    if (this.finalizedSessions.has(sessionId) || this.backgroundFinalizationJobs.has(sessionId)) {
      verboseLog(
        `⏭️  [LiveStreamControllerService] Session ${sessionId} already finalized, skipping`
      );
      return;
    }

    this.backgroundFinalizationJobs.set(sessionId, Promise.resolve());

    verboseLog(`🎬 [LiveStreamControllerService] Starting finalization for session: ${sessionId}`);

    // Flush all pending continuous persistence writes before finalization
    verboseLog(`🔄 [LiveStreamControllerService] Flushing pending writes for ${sessionId}...`);
    await this.streamStateRepository.flushAllPendingWrites();
    verboseLog(`✅ [LiveStreamControllerService] All writes flushed for ${sessionId}`);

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

    // Stop desktop captures for this specific session before finalizing
    if (desktopCapturerService) {
      try {
        await desktopCapturerService.stopCapturesForSession(sessionId);
      } catch (error) {
        console.warn(
          `⚠️ [LiveStreamControllerService] Failed to stop desktop captures for ${sessionId}:`,
          error
        );
      }
    }

    // Finalize all remaining streams (terminals, desktop, app, etc.)
    await this.finalizeResidualStreams(agentId, sessionId, terminalService, desktopService);

    if (jsDebugService) {
      try {
        await jsDebugService.closeSessionsForAgent(agentId, sessionId);
      } catch (error) {
        console.warn(
          `⚠️ [LiveStreamControllerService] Failed to close js-debug sessions for ${sessionId}:`,
          error
        );
      }
    }

    // Flush all pending state writes to ensure persistence before session ends
    verboseLog(`🔄 [LiveStreamControllerService] Flushing pending writes for ${sessionId}...`);
    await this.streamStateRepository.flushAllPendingWrites();
    verboseLog(`✅ [LiveStreamControllerService] All writes flushed for ${sessionId}`);

    this.backgroundFinalizationJobs.delete(sessionId);
    this.finalizedSessions.add(sessionId);

    verboseLog(
      `🔔 [LiveStreamControllerService] Session finalization complete, broadcasting updated state for ${sessionId}`
    );
    notifyActiveSessionsChanged();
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

  private async finalizeBrowserFrames(
    agentId: string,
    sessionId: string,
    streamId: string,
    _entry: any
  ): Promise<{ frameCount: number; framePaths: string[]; localPaths: string[] } | null> {
    try {
      const sanitizedStreamId = StreamSnapshotService.sanitizeStreamId(streamId);
      const sourcePath = this.resolveBrowserFrameSourcePath(agentId, sessionId, streamId);
      if (!sourcePath) {
        console.warn(
          `⚠️ [LiveStreamControllerService] No browser frame source found for ${streamId}`
        );
        return null;
      }

      // Collect all frame files and sort by timestamp
      const frameFiles = fs
        .readdirSync(sourcePath)
        .map(filename => {
          const match = filename.match(/frame-([\d.]+)-/);
          const timestamp = match ? parseFloat(match[1]) : 0;
          return { filename, timestamp, path: path.join(sourcePath, filename) };
        })
        .sort((a, b) => a.timestamp - b.timestamp);

      if (frameFiles.length === 0) {
        verboseLog(
          `ℹ️ [LiveStreamControllerService] No frames found for browser stream ${streamId}`
        );
        return null;
      }

      // Create destination frames directory
      const destPath = this.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId, 'live-streams', sanitizedStreamId, 'frames'],
        { ensureDirectory: true }
      );

      // Copy frames with numbered names and preserve timestamps
      const framePaths: string[] = [];
      const localPaths: string[] = [];
      const frameTimestamps: Record<string, number> = {};
      const frameTimestampsForSnapshot: Record<number, number> = {};

      for (let i = 0; i < frameFiles.length; i++) {
        const frameNum = String(i).padStart(6, '0');
        const destFilename = `frame-${frameNum}.jpg`;
        const destFilePath = path.join(destPath, destFilename);

        // Copy file (convert webp to jpg if needed)
        fs.copyFileSync(frameFiles[i].path, destFilePath);

        // Store frame timestamp in milliseconds (to match action timestamps)
        const timestampInMs = frameFiles[i].timestamp;
        frameTimestamps[String(i)] = timestampInMs;
        frameTimestampsForSnapshot[i] = timestampInMs;

        // Generate aglit-ai://session/ URL
        const aglitSessionUrl = `aglit-ai://session/agents/${agentId}/sessions/${sessionId}/live-streams/${sanitizedStreamId}/frames/${destFilename}`;
        framePaths.push(aglitSessionUrl);
        localPaths.push(destFilePath);
      }

      // Write metadata.json with frame timestamps
      try {
        const metadataPath = path.join(destPath, 'metadata.json');
        await fs.promises.writeFile(metadataPath, JSON.stringify(frameTimestamps, null, 2));
        verboseLog(`✅ [LiveStreamControllerService] Wrote frame timestamps to ${metadataPath}`);
      } catch (metadataError) {
        console.warn(
          `⚠️ [LiveStreamControllerService] Failed to write frame metadata:`,
          metadataError
        );
      }

      // Note: frameTimestamps are persisted to metadata.json above

      verboseLog(
        `✅ [LiveStreamControllerService] Copied ${frameFiles.length} browser frames to ${destPath}`
      );

      return {
        frameCount: frameFiles.length,
        framePaths,
        localPaths,
      };
    } catch (error) {
      console.error(
        `❌ [LiveStreamControllerService] Failed to finalize browser frames for ${streamId}:`,
        error
      );
      return null;
    }
  }

  private async promoteBrowserStreamsToReplay(agentId: string, sessionId: string): Promise<void> {
    const state = this.streamStateRepository.loadState(agentId, sessionId);
    // Derive streamType from appId if not present
    const entries = Object.entries(state).filter(([, entry]) => {
      const streamType =
        entry?.streamType || (entry?.appId ? getStreamTypeFromAppId(entry.appId) : null);
      return streamType === 'browser';
    });
    if (entries.length === 0) {
      return;
    }

    const statusMessage = 'App closed.';

    // Sort browser entries by creation time to ensure consistent numbering
    const sortedEntries = entries.sort(([, a], [, b]) => {
      const aTime = typeof a.updatedAt === 'number' ? a.updatedAt : 0;
      const bTime = typeof b.updatedAt === 'number' ? b.updatedAt : 0;
      return aTime - bTime;
    });

    for (let i = 0; i < sortedEntries.length; i++) {
      const [streamId, entry] = sortedEntries[i];
      const browserNumber = i + 1; // Always number browsers

      const baseTitle =
        (typeof entry?.windowName === 'string' && entry.windowName.trim().length > 0
          ? entry.windowName.trim()
          : undefined) ?? `Browser #${browserNumber}`;

      // Copy browser frames to numbered sequence for playback
      // Frames are continuously persisted, just organize them for replay
      await this.finalizeBrowserFrames(agentId, sessionId, streamId, entry);
    }
  }

  private async finalizeResidualStreams(
    agentId: string,
    sessionId: string,
    terminalService?: TerminalService,
    desktopService?: DesktopService
  ): Promise<void> {
    const state = this.streamStateRepository.loadState(agentId, sessionId);

    // Get all terminal IDs that need backlog finalization
    const terminalBacklogs = new Map<string, string>();
    if (terminalService) {
      try {
        const terminalIds = terminalService.getTerminalIdsFromStorage(agentId, sessionId);
        verboseLog(
          `🔍 [LiveStreamControllerService] Found ${terminalIds.length} terminal(s) in storage for session ${sessionId}`
        );
        for (const terminalId of terminalIds) {
          try {
            const backlog = await terminalService.getTerminalBacklogSnapshot(
              terminalId,
              sessionId,
              agentId
            );
            verboseLog(`🔍 [LiveStreamControllerService] Got backlog for ${terminalId}:`, {
              backlogLength: backlog?.length ?? 0,
              hasBacklog: Boolean(backlog && backlog.trim().length > 0),
            });
            if (backlog && backlog.trim().length > 0) {
              terminalBacklogs.set(terminalId, backlog);
            }
          } catch (terminalError) {
            console.warn(
              `⚠️ [LiveStreamControllerService] Failed to capture terminal backlog for ${terminalId}:`,
              terminalError
            );
          }
        }
      } catch (error) {
        console.warn(
          `⚠️ [LiveStreamControllerService] Failed to capture terminal backlogs for ${sessionId}:`,
          error
        );
      }
    }

    for (const [streamId, entry] of Object.entries(state)) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }

      const status = typeof entry.status === 'string' ? (entry.status as StreamStatus) : 'running';
      if (status === 'ended') {
        continue;
      }

      // Derive streamType from appId if not present (appId is the new canonical identifier)
      const streamType: ReplayStreamType =
        (entry.streamType as ReplayStreamType) ||
        (entry.appId ? (getStreamTypeFromAppId(entry.appId) as ReplayStreamType) : 'app');

      const title =
        typeof entry.title === 'string' && entry.title.trim().length > 0
          ? entry.title.trim()
          : this.defaultTitleForStream(streamType);

      const turnIndex =
        typeof entry.recording?.current?.turnIndex === 'number'
          ? entry.recording.current.turnIndex
          : undefined;

      // Handle terminal streams specially with backlog
      if (streamType === 'terminal') {
        // Extract terminal ID from windowId or streamId
        const terminalService = container.resolve<TerminalService>('TerminalService');
        let terminalId = entry.windowId || streamId.split(':').pop();
        terminalId = terminalService.normalizeTerminalId(terminalId || streamId);

        verboseLog(`🔍 [LiveStreamControllerService] Finalizing terminal stream ${streamId}:`, {
          terminalId,
          hasBacklog: Boolean(terminalBacklogs.get(terminalId)),
          backlogLength: terminalBacklogs.get(terminalId)?.length ?? 0,
        });

        // Check if terminal has frames (content)
        const hasFrames = Array.isArray(entry.frames) && entry.frames.length > 0;
        const hasBacklog = terminalBacklogs.has(terminalId);

        if (!hasFrames && !hasBacklog) {
          verboseLog(
            `👻 [LiveStreamControllerService] treating ${streamId} as ghost terminal (empty) - marking ended without snapshot`
          );
          this.streamStateRepository.updateStream(agentId, sessionId, streamId, {
            status: 'ended',
            updatedAt: Date.now(),
          });
          continue;
        }

        const backlog = terminalId ? terminalBacklogs.get(terminalId) : undefined;
        await this.finalizeTerminalStream(agentId, sessionId, streamId, entry, backlog);
        continue;
      }

      // Handle desktop/app streams - stop capture and mark ended
      if (streamType === 'desktop' || streamType === 'app') {
        if (desktopService) {
          try {
            await desktopService.stopDesktopStream(
              agentId,
              sessionId,
              streamId,
              'cancelled',
              title,
              streamType
            );
          } catch (error) {
            console.warn(
              `⚠️ [LiveStreamControllerService] Failed to stop desktop stream ${streamId}:`,
              error
            );
          }
        }
      }

      // Frames are continuously persisted - just update status to 'ended'
      this.streamStateRepository.updateStream(agentId, sessionId, streamId, {
        status: 'ended',
        updatedAt: Date.now(),
      });
    }
  }

  private async finalizeTerminalStream(
    agentId: string,
    sessionId: string,
    streamId: string,
    _entry: any,
    backlog: string | undefined
  ): Promise<void> {
    // Persist terminal backlog as asset file if available
    // (frames with terminal text are already continuously persisted during streaming)
    const normalizedBacklog = backlog && backlog.trim().length > 0 ? backlog : undefined;
    if (normalizedBacklog) {
      await this.persistTerminalBacklogAsset(agentId, sessionId, streamId, normalizedBacklog);
    }

    // Frames are continuously persisted - just update status to 'ended'
    this.streamStateRepository.updateStream(agentId, sessionId, streamId, {
      status: 'ended',
      updatedAt: Date.now(),
    });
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
      const sanitizedStream = StreamSnapshotService.sanitizeStreamId(streamId) || 'terminal';
      const relativeDir = path.join('terminal-assets');
      const directory = this.storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId, relativeDir],
        { ensureDirectory: true }
      );

      const fileName = `${sanitizedStream}.ansi`;
      const filePath = path.join(directory, fileName);
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });

      // Check if path exists as a directory and remove it (legacy cleanup)
      try {
        const stats = await fs.promises.stat(filePath);
        if (stats.isDirectory()) {
          console.warn(
            `⚠️ [LiveStreamControllerService] Removing directory at ${filePath} to write backlog file`
          );
          await fs.promises.rm(filePath, { recursive: true, force: true });
        }
      } catch (err) {
        // File doesn't exist, that's fine
      }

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
    // Exhaustive check - all LiveStreamType values must be handled
    switch (streamType) {
      case 'browser':
      case 'app':
      case 'desktop':
      case 'terminal':
      case 'file':
      case 'image':
      case 'video':
        return streamType;
      default: {
        // TypeScript will error if we miss any LiveStreamType value
        const _exhaustiveCheck: never = streamType;
        console.error(`[LiveStreamControllerService] Invalid streamType: ${_exhaustiveCheck}`);
        return 'file'; // Safe fallback
      }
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

// Ensure string tokens resolve to the singleton implementation to support interface-based injection.
if (!container.isRegistered('LiveStreamControllerService')) {
  container.register<LiveStreamController>('LiveStreamControllerService', {
    useToken: LiveStreamControllerService,
  });
}

if (!container.isRegistered('LiveStreamController')) {
  container.register<LiveStreamController>('LiveStreamController', {
    useToken: 'LiveStreamControllerService',
  });
}
