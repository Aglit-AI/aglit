/* eslint-disable no-case-declarations */
import * as fs from 'fs';
import * as os from 'os';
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
  VisualFrame,
  WindowIdentity,
} from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS, getDefaultAppName, getStreamTypeFromAppId } from '@aglit-ai/types';

import { APP_SCHEME } from '../../config/app-scheme';
import {
  broadcastToSubscribers,
  getActiveProviderInvocations,
  getProviderInvocationEntry,
  notifyActiveSessionsChanged,
} from '../chat/chat-orchestrator-service';
import {
  getSessionTimelineLastModified,
  readSessionUserTurnTimestamps,
} from '../chat/session-timeline-log';
import { readSessionAgentIdFromPath } from '../chat/session-path-resolver';
import type { BrowserService } from '../core/browser/browser-automation-service';
import { isBrowserAppIcon } from '../core/browser/browser-app-icons';
import type { WindowRecordingService } from '../core/window/window-recording-service';
import { DesktopService } from '../core/desktop-automation-service';
import { WindowManagementService } from '../core/window';
import { FileStorageManager } from '../core/file-storage-manager';
import type { TerminalService } from '../core/terminal/terminal-automation-service';
import type { RemoteAccessService } from '../remote/remote-access-service';
import { LiveStreamEventStore } from './live-stream-event-store';
import { StreamStateRepository } from './stream-state-repository';

type StreamStatus = 'running' | 'ended' | 'error';
import { buildDefaultToolReason } from '../tool/tool-reason';

type PublishEventOptions = {
  forceFrameBroadcast?: boolean;
};

const DEFAULT_TERMINAL_APP_ICON =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cGF0aCBkPSJNMTYgMjJsMTIgMTAtMTIgMTAiIHN0cm9rZT0iI0E1QjRGQyIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiLz48cGF0aCBkPSJNMzIgNDRoMTYiIHN0cm9rZT0iI0E1QjRGQyIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWNhcD0icm91bmQiLz48L3N2Zz4K';

const DEFAULT_DESKTOP_APP_ICON =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByeD0iMTIiIGZpbGw9IiMwRjE3MkEiLz48cmVjdCB4PSIxMiIgeT0iMTQiIHdpZHRoPSI0MCIgaGVpZ2h0PSIyOCIgcng9IjQiIGZpbGw9IiMxRTI5M0IiIHN0cm9rZT0iIzM4QkRGOCIgc3Ryb2tlLXdpZHRoPSI0Ii8+PHJlY3QgeD0iMjIiIHk9IjQ4IiB3aWR0aD0iMjAiIGhlaWdodD0iNCIgcng9IjIiIGZpbGw9IiMzOEJERjgiLz48L3N2Zz4K';

const getDesktopDeviceName = (): string =>
  os.hostname().replace(/\.(local|localdomain|lan|home)$/i, '');

const applyDesktopEventIdentity = (event: LiveStreamPublishPayload): void => {
  if (event.appId !== WELL_KNOWN_APP_IDS.DESKTOP) {
    return;
  }
  // Assigned phone screens keep their backend-resolved hardware identity.
  if (event.registeredDeviceId) return;
  event.appName = getDesktopDeviceName();
  if (typeof event.desktopPlatform !== 'string' || event.desktopPlatform.trim().length === 0) {
    event.desktopPlatform = process.platform;
  }
};

export type StreamIdentityHints = {
  streamId?: string | null;
  appId?: string | null;
  windowId?: string | number | null;
  tabId?: string | number | null;
  tabName?: string | null;
  windowName?: string | null;
  streamType?: LiveStreamType | string | null;
  displayId?: string | null;
  screenIndex?: string | null;
};

/**
 * Derive stream identity from streamType when top-level fields are missing.
 * Used as fallback when payload doesn't have appId/appName/windowId/windowName.
 */
const deriveStreamIdentityFromType = (
  streamType: string,
  streamId: string
): {
  appId: string;
  appName: string;
  windowId: string;
  windowName: string;
  desktopPlatform?: string;
} => {
  switch (streamType) {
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
        appName: getDesktopDeviceName(),
        windowId: 'display:1',
        windowName: 'Display #1',
        desktopPlatform: process.platform,
      };
    default:
      // App streams (including browsers) use their bundle ID directly
      // e.g., "com.google.Chrome", "com.apple.Safari", "com.apple.finder"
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
  desktopService?: DesktopService;
  desktopCapturerService?: WindowRecordingService;
  terminalService?: TerminalService;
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
  private static readonly TERMINAL_BACKLOG_SWEEP_INTERVAL_MS = 60 * 1000;
  private static readonly TERMINAL_BACKLOG_MAX_TIMESTAMPED_FILES = 20;
  private static readonly TERMINAL_BACKLOG_TIMESTAMPED_MAX_AGE_MS = 2 * 24 * 60 * 60 * 1000;
  private static readonly WINDOW_IDENTITY_CACHE_TTL_MS = 5_000;

  private readonly controllers = new Map<ManagedStreamType, StreamController>();
  private readonly turnCache = new Map<
    string,
    { mtime: number; turns: Array<{ timestamp: number }> }
  >();
  private readonly finalizedSessions = new Set<string>();
  private readonly backgroundFinalizationJobs = new Map<string, Promise<void>>();

  // Stream tracking
  private readonly streamCreatedAt = new Map<string, number>();
  private readonly ensuredStateManifest = new Set<string>();

  // Throttle outgoing visual frame broadcasts to prevent flooding frontend
  private readonly lastFrameBroadcastTime = new Map<string, number>();
  private static readonly FRAME_BROADCAST_MIN_MS = 250; // Default: Broadcast visual frames at most every 0.25s
  private static readonly FRAME_BROADCAST_MIN_MS_INTERACTIVE = 150; // Interactive mode: 150ms for faster feedback
  // Per-stream override for throttle interval (key: agentId/sessionId/streamId, value: intervalMs)
  private readonly frameBroadcastIntervalOverride = new Map<string, number>();
  private readonly windowIdentityCache = new Map<
    string,
    { timestamp: number; identity: WindowIdentity | null }
  >();
  private readonly pendingWindowIdentityResolutions = new Map<
    string,
    Promise<WindowIdentity | null>
  >();

  // Session-level locks to prevent race conditions on state.json writes
  private readonly persistLocks = new Map<string, Promise<void>>();
  private readonly terminalBacklogPruneByDirectory = new Map<string, number>();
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

  private normalizeStreamIdentifierCandidate(value: unknown): string | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(Math.trunc(value));
    }
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private resolvePublishedStreamId(
    streamId: unknown,
    payload: {
      appId?: string | null;
      type?: string | null;
      tabId?: string | number | null;
      targetTabId?: string | number | null;
    }
  ): string | null {
    const normalizedStreamId = this.normalizeStreamIdentifierCandidate(streamId);
    const normalizedTabId = this.normalizeStreamIdentifierCandidate(
      payload.tabId ?? payload.targetTabId
    );
    const normalizedType =
      typeof payload.type === 'string' && payload.type.trim().length > 0
        ? payload.type.trim().toLowerCase()
        : null;
    const inferredType =
      typeof payload.appId === 'string' && payload.appId.trim().length > 0
        ? getStreamTypeFromAppId(payload.appId)
        : null;
    const isBrowserStream = inferredType === 'browser' || normalizedType === 'browser';

    if (isBrowserStream && normalizedTabId) {
      return normalizedTabId;
    }
    return normalizedStreamId;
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
    } else {
      const clampedInterval = Math.max(
        100,
        Math.min(intervalMs, LiveStreamControllerService.FRAME_BROADCAST_MIN_MS)
      );
      this.frameBroadcastIntervalOverride.set(key, clampedInterval);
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

  private async resolveWindowIdentity(windowId?: string | null): Promise<WindowIdentity | null> {
    const trimmed =
      typeof windowId === 'string' && windowId.trim().length > 0 ? windowId.trim() : null;
    if (!trimmed) {
      return null;
    }
    const cacheKey = trimmed;
    const now = Date.now();
    const cachedIdentity = this.windowIdentityCache.get(cacheKey);
    if (
      cachedIdentity &&
      now - cachedIdentity.timestamp < LiveStreamControllerService.WINDOW_IDENTITY_CACHE_TTL_MS
    ) {
      return cachedIdentity.identity;
    }

    const pendingResolution = this.pendingWindowIdentityResolutions.get(cacheKey);
    if (pendingResolution) {
      return pendingResolution;
    }

    const resolvePromise = (async (): Promise<WindowIdentity | null> => {
      try {
        const identity = await this.windowManagementService.getWindowIdentity(trimmed);
        this.windowIdentityCache.set(cacheKey, { timestamp: Date.now(), identity });
        return identity;
      } catch {
        // Window identity resolution can fail for various reasons (window closed, etc.)
        // This is expected and not an error - fallback identity will be used
        this.windowIdentityCache.set(cacheKey, { timestamp: Date.now(), identity: null });
        return null;
      } finally {
        this.pendingWindowIdentityResolutions.delete(cacheKey);
      }
    })();
    this.pendingWindowIdentityResolutions.set(cacheKey, resolvePromise);

    try {
      return await resolvePromise;
    } catch {
      return null;
    }
  }

  private sanitizeBrowserStreamIdForPath(streamId: string): string {
    const normalized = streamId.replace(/[^a-zA-Z0-9-_]+/g, '_');
    const condensed = normalized.replace(/_+/g, '_').replace(/^_+|_+$/g, '');
    return condensed.length > 0 ? condensed.toLowerCase() : 'stream';
  }

  private async populateEventIdentity(event: LiveStreamPublishPayload): Promise<void> {
    const normalizeString = (value?: string | null): string | undefined => {
      if (typeof value !== 'string') {
        return undefined;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    };

    const applyDefaultIcon = (): void => {
      if (!event.appIcon) {
        if (event.appId === WELL_KNOWN_APP_IDS.TERMINAL) {
          event.appIcon = DEFAULT_TERMINAL_APP_ICON;
        } else if (event.appId === WELL_KNOWN_APP_IDS.DESKTOP) {
          event.appIcon = DEFAULT_DESKTOP_APP_ICON;
        }
      }
    };

    const hasCompleteIdentity =
      !!normalizeString(event.appId) &&
      !!normalizeString(event.appName) &&
      !!normalizeString(event.windowId) &&
      !!normalizeString(event.windowName);
    if (hasCompleteIdentity) {
      applyDesktopEventIdentity(event);
      applyDefaultIcon();
      return;
    }

    const resolvedIdentity = await this.resolveWindowIdentity(event.windowId);
    if (resolvedIdentity) {
      const resolvedAppId = normalizeString(resolvedIdentity.appId);
      const resolvedAppName = normalizeString(resolvedIdentity.appName);
      const resolvedWindowId = normalizeString(resolvedIdentity.windowId);
      const resolvedTabId = normalizeString(resolvedIdentity.tabId);
      const resolvedTabName = normalizeString(resolvedIdentity.tabName);
      const resolvedWindowName = normalizeString(resolvedIdentity.windowName);

      if (!normalizeString(event.appId) && resolvedAppId) {
        event.appId = resolvedAppId;
      }
      if (!normalizeString(event.appName) && resolvedAppName) {
        event.appName = resolvedAppName;
      }
      if (!normalizeString(event.windowId) && resolvedWindowId) {
        event.windowId = resolvedWindowId;
      }
      if (!normalizeString(event.tabId) && resolvedTabId) {
        event.tabId = resolvedTabId;
      }
      if (!normalizeString(event.tabName) && resolvedTabName) {
        event.tabName = resolvedTabName;
      }
      if (!normalizeString(event.windowName) && resolvedWindowName) {
        event.windowName = resolvedWindowName;
      }
      if (!event.appId && resolvedWindowId) {
        event.appId = resolvedWindowId;
      }
      if (!event.appName && resolvedWindowName) {
        event.appName = resolvedWindowName;
      }
      if (!event.windowId) {
        event.windowId = resolvedWindowId ?? event.streamId;
      }
      if (!event.windowName) {
        event.windowName = resolvedWindowName ?? 'Window';
      }
      if (!event.tabName && resolvedTabName) {
        event.tabName = resolvedTabName;
      }
      // Identity fields after resolution - only log in debug mode
      // These are expected for many stream types and not worth warning about
      if (!normalizeString(event.appIcon) && typeof resolvedIdentity.appIcon !== 'undefined') {
        event.appIcon = resolvedIdentity.appIcon;
      }
      if (
        event.appId === WELL_KNOWN_APP_IDS.DESKTOP &&
        (typeof event.desktopPlatform !== 'string' || event.desktopPlatform.trim().length === 0) &&
        typeof resolvedIdentity.desktopPlatform === 'string'
      ) {
        event.desktopPlatform = resolvedIdentity.desktopPlatform;
      }
      applyDesktopEventIdentity(event);
      applyDefaultIcon();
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
    // Apply fallback identity when no resolvedIdentity available
    // This is normal for many stream types (browser, file, etc.) - no need to warn
    event.appId = event.appId ?? fallbackIdentity.appId;
    event.appName = event.appName ?? fallbackIdentity.appName;
    event.windowId = event.windowId ?? fallbackIdentity.windowId;
    event.windowName = event.windowName ?? fallbackIdentity.windowName;
    if (
      event.appId === WELL_KNOWN_APP_IDS.DESKTOP &&
      (typeof event.desktopPlatform !== 'string' || event.desktopPlatform.trim().length === 0) &&
      typeof fallbackIdentity.desktopPlatform === 'string'
    ) {
      event.desktopPlatform = fallbackIdentity.desktopPlatform;
    }
    applyDesktopEventIdentity(event);
    applyDefaultIcon();
  }

  async publishEvent(
    agentId?: string | null,
    sessionId?: string | null,
    event?: LiveStreamPublishPayload,
    options: PublishEventOptions = {}
  ): Promise<void> {
    if (!agentId || !sessionId || !event) {
      console.warn('[LiveStreamControllerService] Missing identifiers for publish', {
        hasAgentId: !!agentId,
        hasSessionId: !!sessionId,
        hasEvent: !!event,
      });
      return;
    }

    const explicitIncomingAppIcon =
      typeof event.appIcon === 'string' && event.appIcon.trim().length > 0
        ? event.appIcon.trim()
        : null;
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

    const resolvedStreamId = this.resolvePublishedStreamId(
      normalizedEvent.streamId,
      normalizedEvent
    );
    if (!resolvedStreamId) {
      console.warn('[LiveStreamControllerService] Missing streamId after normalization', {
        agentId,
        sessionId,
        event: normalizedEvent,
      });
      return;
    }
    normalizedEvent.streamId = resolvedStreamId;

    const existingEntry = this.streamStateRepository.loadState(agentId, sessionId)[
      resolvedStreamId
    ];
    if (
      !explicitIncomingAppIcon &&
      typeof existingEntry?.appIcon === 'string' &&
      existingEntry.appIcon.trim().length > 0
    ) {
      normalizedEvent.appIcon = existingEntry.appIcon.trim();
    }
    const existingCreatedAt =
      typeof existingEntry?.createdAt === 'number' && Number.isFinite(existingEntry.createdAt)
        ? existingEntry.createdAt
        : undefined;
    if (
      typeof normalizedEvent.createdAt !== 'number' ||
      !Number.isFinite(normalizedEvent.createdAt)
    ) {
      normalizedEvent.createdAt = existingCreatedAt ?? normalizedEvent.timestamp ?? Date.now();
    }

    const key = `${agentId}:${sessionId}:${resolvedStreamId}`;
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
      options.forceFrameBroadcast === true ||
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
      // Determine stream type from appId
      const streamType: ManagedStreamType | null =
        normalizeManagedStreamType(
          finalEvent.appId ? getStreamTypeFromAppId(finalEvent.appId) : null
        ) ?? normalizeManagedStreamType(finalEvent.type as LiveStreamType | string | undefined);

      if (streamType === 'terminal') {
        // Only persist backlog if the event doesn't already have terminal frames.
        // publishTerminalEvent already writes the asset file and includes frames;
        // calling persistTerminalBacklogContinuously again would create duplicate
        // frame files with slightly different timestamps, causing the UI to show
        // the terminal prompt/content twice.
        const hasTerminalFrames =
          Array.isArray(finalEvent.frames) &&
          finalEvent.frames.some(f => f.type === 'terminal' && f.path);
        if (!hasTerminalFrames) {
          await this.persistTerminalBacklogContinuously(agentId, sessionId, finalEvent.streamId);
        }
        this.ensureSessionStateManifest(agentId, sessionId);
      }
    }

    // Determine stream type for logging (recalculated here since previous streamType is block-scoped)
    const eventStreamType: ManagedStreamType | null =
      normalizeManagedStreamType(
        finalEvent.appId ? getStreamTypeFromAppId(finalEvent.appId) : null
      ) ?? normalizeManagedStreamType(finalEvent.type as LiveStreamType | string | undefined);

    try {
      if (canBroadcastFrame && isVisualFrameEvent && finalEvent.streamId) {
        await this.waitForVisualFrameWrites(agentId, sessionId, finalEvent.streamId);
      }

      const activeSessions = getActiveProviderInvocations(true);
      const session = activeSessions.find(s => s.sessionId === sessionId);

      if (eventStreamType === 'terminal') {
        verboseLog(`[LiveStreamControllerService] Looking up session for terminal event:`, {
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
          event: finalEvent,
        };

        const hasSubscribers = entry?.subscribers && entry.subscribers.size > 0;

        // Debug-only: this runs on a hot path and is too expensive for default logs
        verboseLog(`[LiveStreamControllerService] Emitting live_stream_event:`, {
          streamType: eventStreamType,
          appId: finalEvent.appId,
          streamId: session.streamId,
          eventStreamId: finalEvent.streamId,
          sessionId,
          sourceSessionId: sessionId,
          subscriberCount: entry?.subscribers?.size ?? 0,
          hasWriteEvent: !!entry?.writeEvent,
          frameCount: finalEvent.frames?.length ?? 0,
          canBroadcast: canBroadcastFrame,
          willBroadcast: canBroadcastFrame
            ? hasSubscribers
              ? 'subscribers'
              : entry?.writeEvent
                ? 'writeEvent'
                : 'none'
            : 'blocked',
        });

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
      } else {
        // Strict routing: do not reassign to another session and do not fallback-broadcast.
        verboseLog(`[LiveStreamControllerService] No session for live_stream_event:`, {
          streamType: eventStreamType,
          appId: finalEvent.appId,
          eventStreamId: finalEvent.streamId,
          sessionId,
          activeSessionIds: activeSessions.map(s => s.sessionId),
          dropped: true,
        });
      }
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to broadcast event for ${agentId}/${sessionId}:`,
        error
      );
    }
  }

  private async waitForVisualFrameWrites(
    agentId: string,
    sessionId: string,
    streamId: string
  ): Promise<void> {
    try {
      await Promise.race([
        this.streamStateRepository.waitForPendingFrameWrites(agentId, sessionId, streamId),
        new Promise(resolve => setTimeout(resolve, 2000)),
      ]);
    } catch {
      // Best-effort: avoid blocking broadcasts on unexpected errors.
    }
  }

  async annotateStreamAction(params: AnnotateParams): Promise<void> {
    const { agentId, sessionId, streamId, streamType, toolResult } = params;
    if (!agentId || !sessionId || !streamId) {
      // Missing identifiers is expected in some cases - not worth warning
      return;
    }

    // Ensure streamId is present on metadata for downstream consumers (UI previews)
    if (toolResult && typeof toolResult === 'object') {
      const metadata = (toolResult as any).metadata;
      if (!metadata || typeof metadata !== 'object') {
        (toolResult as any).metadata = {};
      }
      ((toolResult as any).metadata as Record<string, unknown>).streamId = streamId;
      if (!(toolResult as any)._meta || typeof (toolResult as any)._meta !== 'object') {
        (toolResult as any)._meta = {};
      }
      ((toolResult as any)._meta as Record<string, unknown>).streamId = streamId;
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

    const resolvedStreamId = this.resolvePublishedStreamId(streamId, normalizedSnapshot);
    if (!resolvedStreamId) {
      console.warn('[LiveStreamControllerService] Missing streamId for snapshot persistence', {
        agentId,
        sessionId,
        streamId,
        snapshot: normalizedSnapshot,
      });
      return;
    }
    normalizedSnapshot.streamId = resolvedStreamId;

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

    await controller.persistSnapshot(
      { agentId, sessionId, streamId: resolvedStreamId, streamType },
      finalSnapshot
    );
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
  getStreamStateAsync(agentId: string, sessionId: string): Promise<Record<string, any>> {
    return this.streamStateRepository.loadStateWithFramesAsync(agentId, sessionId);
  }

  getStreamState(agentId: string, sessionId: string): Record<string, any> {
    return this.streamStateRepository.loadStateWithFrames(agentId, sessionId);
  }

  /**
   * Resolve the canonical browser frame source path.
   */
  private resolveBrowserFrameSourcePath(
    agentId: string,
    sessionId: string,
    streamId: string
  ): string | null {
    // streamId is the windowId (UUID format like bd798297-2efb-4dcb-86b5-fa6555a2c92b)
    const sanitizedStreamId = this.sanitizeBrowserStreamIdForPath(streamId);
    return this.storageManager.getFullFilePath(
      [
        'agents',
        agentId,
        'sessions',
        sessionId,
        'browsers',
        sanitizedStreamId,
        'live-stream',
        'browser',
        sanitizedStreamId,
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
      const now = Date.now();

      // Keep terminal backlog in a stable asset file to avoid unbounded file growth.
      const backlogFilename = `${streamId}.ansi`;
      const backlogPath = this.storageManager.getFullFilePath(
        ['sessions', sessionId, 'terminal-assets', backlogFilename],
        { ensureParent: true } // Only ensure parent directory, not the file itself
      );
      const terminalAssetsDir = path.dirname(backlogPath);

      // Write backlog to file
      fs.writeFileSync(backlogPath, truncatedBacklog, 'utf-8');
      this.maybePruneTimestampedTerminalBacklogs(terminalAssetsDir, streamId);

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

        // Create terminal frame pointing to the asset file (with timestamp for unique frames)
        const terminalFrame: TerminalFrame = {
          type: 'terminal',
          path: this.buildTerminalBacklogPath(agentId, sessionId, streamId),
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

        this.ensureSessionStateManifest(agentId, sessionId);
      }
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to persist terminal backlog continuously for ${streamId}:`,
        error
      );
    }
  }

  private buildTerminalBacklogPath(agentId: string, sessionId: string, streamId: string): string {
    const filename = `${streamId}.ansi`;
    return `/session-assets/sessions/${sessionId}/terminal-assets/${filename}`;
  }

  private maybePruneTimestampedTerminalBacklogs(directory: string, streamId: string): void {
    const now = Date.now();
    const key = `${directory}:${streamId}`;
    const lastSweep = this.terminalBacklogPruneByDirectory.get(key) ?? 0;
    if (now - lastSweep < LiveStreamControllerService.TERMINAL_BACKLOG_SWEEP_INTERVAL_MS) {
      return;
    }
    this.terminalBacklogPruneByDirectory.set(key, now);
    void this.pruneTimestampedTerminalBacklogs(directory, streamId);
  }

  private async pruneTimestampedTerminalBacklogs(
    directory: string,
    streamId: string
  ): Promise<void> {
    try {
      const entries = await fs.promises.readdir(directory, { withFileTypes: true });
      const now = Date.now();
      const candidates: Array<{ filePath: string; mtimeMs: number }> = [];

      for (const entry of entries) {
        if (!entry.isFile()) {
          continue;
        }
        if (!entry.name.startsWith(`${streamId}-`) || !entry.name.endsWith('.ansi')) {
          continue;
        }
        const filePath = path.join(directory, entry.name);
        try {
          const stats = await fs.promises.stat(filePath);
          if (
            now - stats.mtimeMs >
            LiveStreamControllerService.TERMINAL_BACKLOG_TIMESTAMPED_MAX_AGE_MS
          ) {
            await fs.promises.unlink(filePath);
            continue;
          }
          candidates.push({ filePath, mtimeMs: stats.mtimeMs });
        } catch {
          // Ignore races with concurrent cleanup.
        }
      }

      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const toDelete = candidates.slice(
        LiveStreamControllerService.TERMINAL_BACKLOG_MAX_TIMESTAMPED_FILES
      );
      for (const file of toDelete) {
        try {
          await fs.promises.unlink(file.filePath);
        } catch {
          // Ignore races with concurrent cleanup.
        }
      }
    } catch (error: any) {
      if (error?.code !== 'ENOENT') {
        console.warn(
          `⚠️ [LiveStreamControllerService] Failed to prune terminal backlog artifacts in ${directory}:`,
          error
        );
      }
    }
  }

  private ensureSessionStateManifest(agentId: string, sessionId: string): void {
    const key = `${agentId}:${sessionId}`;
    if (this.ensuredStateManifest.has(key)) {
      return;
    }

    const statePath = this.storageManager.getFullFilePath(
      ['sessions', sessionId, 'live-streams', 'state.json'],
      { ensureParent: true }
    );

    if (!fs.existsSync(statePath)) {
      try {
        fs.mkdirSync(path.dirname(statePath), { recursive: true });
        fs.writeFileSync(statePath, '{}');
      } catch (error) {
        console.warn(
          `⚠️ [LiveStreamControllerService] Failed to create initial state manifest for ${agentId}/${sessionId}:`,
          error
        );
      }
      this.streamStateRepository.flushPendingStateWrites(agentId, sessionId);
    }

    if (fs.existsSync(statePath)) {
      this.ensuredStateManifest.add(key);
    }
  }

  private async annotateLiveStreamWithAction(
    agentId: string,
    sessionId: string,
    streamId: string,
    toolResult: { _meta?: Record<string, unknown> },
    fallbackStreamType: ManagedStreamType
  ): Promise<void> {
    const meta = (toolResult._meta ?? {}) as Record<string, unknown>;
    const metadataRecord =
      toolResult && typeof toolResult === 'object' && 'metadata' in toolResult
        ? ((toolResult as { metadata?: Record<string, unknown> }).metadata ?? null)
        : null;
    const pickFirstNonEmptyString = (...values: unknown[]): string | undefined => {
      for (const value of values) {
        if (typeof value !== 'string') {
          continue;
        }
        const trimmed = value.trim();
        if (trimmed.length > 0) {
          return trimmed;
        }
      }
      return undefined;
    };
    const isBrowserActionDebugLabel = (value: string): boolean =>
      /^(?:🖱️\s*)?clicked(?:\s+selector\b|\s+at\b|\s+\d+(?:\s+\d+)*\b|\s*\()/i.test(value) ||
      /^(?:debug|debugger)\s*:/i.test(value);
    const pickFirstPresentationString = (...values: unknown[]): string | undefined => {
      for (const value of values) {
        const candidate = pickFirstNonEmptyString(value);
        if (!candidate) {
          continue;
        }
        if (fallbackStreamType === 'browser' && isBrowserActionDebugLabel(candidate)) {
          continue;
        }
        return candidate;
      }
      return undefined;
    };
    const toIdentifierString = (value: unknown): string | undefined => {
      if (typeof value === 'number' && Number.isFinite(value)) {
        return String(Math.trunc(value));
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : undefined;
      }
      return undefined;
    };

    const actionTypeValue = pickFirstNonEmptyString(meta.action, metadataRecord?.action);
    const hasAction = Boolean(actionTypeValue);
    const actionDescription =
      hasAction && actionTypeValue ? this.buildActionDescription(actionTypeValue, meta) : null;
    const actionReason = hasAction ? this.extractActionReason(toolResult) : null;
    const derivedAppIcon = pickFirstNonEmptyString(meta.appIcon, metadataRecord?.appIcon);
    const explicitDisplayName = pickFirstPresentationString(
      meta.displayName,
      metadataRecord?.displayName
    );
    const derivedDisplayName =
      explicitDisplayName ??
      (fallbackStreamType === 'browser' ? undefined : (actionReason ?? undefined));
    const derivedAppName = pickFirstNonEmptyString(
      meta.appName,
      metadataRecord?.appName,
      explicitDisplayName
    );
    const derivedWindowName = pickFirstPresentationString(
      meta.windowName,
      meta.windowTitle,
      metadataRecord?.windowName,
      metadataRecord?.windowTitle,
      meta.tabName,
      meta.tabTitle,
      metadataRecord?.tabName,
      metadataRecord?.tabTitle
    );
    const derivedTabId =
      toIdentifierString(meta.tabId) ??
      toIdentifierString(meta.targetTabId) ??
      toIdentifierString(metadataRecord?.tabId) ??
      toIdentifierString(metadataRecord?.targetTabId);
    const derivedTabName = pickFirstPresentationString(
      meta.tabName,
      meta.tabTitle,
      metadataRecord?.tabName,
      metadataRecord?.tabTitle
    );
    const hasMetadataUpdates = Boolean(
      derivedAppIcon ||
      derivedDisplayName ||
      derivedAppName ||
      derivedWindowName ||
      derivedTabId ||
      derivedTabName
    );

    if (!hasAction && !hasMetadataUpdates) {
      return;
    }

    if (hasAction && !actionDescription && !hasMetadataUpdates) {
      return;
    }

    const state = this.streamStateRepository.loadState(agentId, sessionId);
    let resolvedStreamId = streamId;
    let currentStream = state[resolvedStreamId];

    if (!currentStream) {
      const reusedStreamId = this.findMatchingStreamFromMetadata(state, fallbackStreamType, meta);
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
      const isVisualFallbackStream =
        fallbackStreamType === 'browser' ||
        fallbackStreamType === 'desktop' ||
        fallbackStreamType === 'app';
      if (isVisualFallbackStream) {
        verboseLog(
          `[LiveStreamControllerService] Skipping annotation-only auto-create for visual stream ${streamId} (${fallbackStreamType})`
        );
        return;
      }
      // Auto-create stream from tool metadata for resumed sessions or late annotations
      const appId = (meta.appId as string | undefined) ?? undefined;
      const windowId = (meta.windowId as string | undefined) ?? undefined;
      const tabId =
        (typeof meta.tabId === 'string' && meta.tabId.trim().length > 0
          ? meta.tabId.trim()
          : undefined) ||
        (typeof meta.tabId === 'number' && Number.isFinite(meta.tabId)
          ? String(Math.trunc(meta.tabId))
          : undefined);

      const pickFirstString = (keys: string[]): string | undefined => {
        for (const source of [meta, metadataRecord]) {
          if (!source) {
            continue;
          }
          for (const key of keys) {
            const candidate = source[key];
            if (typeof candidate === 'string' && candidate.trim().length > 0) {
              return candidate.trim();
            }
          }
        }
        return undefined;
      };

      const metaAppName = pickFirstString(['appName', 'applicationName']);
      const metaWindowName = pickFirstString(['windowName', 'windowTitle', 'displayName']);
      const metaTabName = pickFirstString(['tabName', 'tabTitle', 'pageTitle', 'title']);
      const metaWorkingDirectory = pickFirstString([
        'workingDirectory',
        'rawWorkingDirectory',
        'shell',
      ]);

      const isTerminal =
        fallbackStreamType === 'terminal' ||
        (appId && appId.toLowerCase() === WELL_KNOWN_APP_IDS.TERMINAL);

      const resolvedAppName =
        metaAppName ??
        (isTerminal && process.platform === 'win32'
          ? getDefaultAppName(WELL_KNOWN_APP_IDS.TERMINAL)
          : appId || 'Browser');

      const resolvedWindowName =
        metaWindowName ??
        (isTerminal && process.platform === 'win32'
          ? (metaWorkingDirectory ?? 'Terminal')
          : 'Window');

      const now = Date.now();
      currentStream = {
        streamId: resolvedStreamId,
        streamType: fallbackStreamType,
        appId: appId || resolvedStreamId,
        windowId: windowId || resolvedStreamId,
        tabId,
        appName: resolvedAppName,
        tabName: metaTabName,
        windowName: resolvedWindowName,
        createdAt: now,
        updatedAt: now,
        annotations: [],
      };
      // Persist the new stream immediately
      this.streamStateRepository.updateStream(agentId, sessionId, resolvedStreamId, currentStream);
    }

    const currentDisplayName = pickFirstNonEmptyString(
      (currentStream as Record<string, unknown>).displayName
    );
    const generatedIdentifierNames = new Set(
      [
        resolvedStreamId,
        (currentStream as Record<string, unknown>).streamId,
        (currentStream as Record<string, unknown>).windowId,
        (currentStream as Record<string, unknown>).appId,
      ]
        .map(value => toIdentifierString(value))
        .filter((value): value is string => Boolean(value))
    );
    const currentDisplayNameIsGenerated =
      !currentDisplayName || generatedIdentifierNames.has(currentDisplayName);
    const shouldPersistDisplayName = Boolean(
      derivedDisplayName &&
      ((explicitDisplayName && fallbackStreamType === 'terminal' && actionTypeValue === 'open') ||
        (explicitDisplayName &&
          fallbackStreamType === 'browser' &&
          currentDisplayNameIsGenerated) ||
        (!explicitDisplayName &&
          fallbackStreamType !== 'browser' &&
          actionReason &&
          currentDisplayNameIsGenerated))
    );

    const existingAnnotations = Array.isArray((currentStream as any).annotations)
      ? ((currentStream as any).annotations as any[])
      : [];
    const lastAnnotation = existingAnnotations[existingAnnotations.length - 1] as Record<
      string,
      any
    >;

    const incomingExecutionId =
      (meta.executionId as string | undefined) ??
      (((toolResult as any).metadata as Record<string, unknown> | undefined)?.executionId as
        | string
        | undefined);

    const lastExecutionId = lastAnnotation?.executionId;

    const now = Date.now();
    const updatePayload: any = {
      updatedAt: now,
    };
    if (shouldPersistDisplayName) {
      updatePayload.displayName = derivedDisplayName;
    }
    // Tool actions carry the browser app icon; captured page frames carry the site favicon.
    // Keep the site identity until another page capture replaces it.
    if (
      derivedAppIcon &&
      !(
        fallbackStreamType === 'browser' &&
        isBrowserAppIcon(derivedAppIcon) &&
        pickFirstNonEmptyString(currentStream.appIcon) &&
        !isBrowserAppIcon(currentStream.appIcon)
      )
    ) {
      updatePayload.appIcon = derivedAppIcon;
    }
    if (derivedAppName) {
      updatePayload.appName = derivedAppName;
    }
    if (derivedWindowName) {
      updatePayload.windowName = derivedWindowName;
    }
    if (derivedTabId) {
      updatePayload.tabId = derivedTabId;
    }
    if (derivedTabName) {
      updatePayload.tabName = derivedTabName;
    }

    let annotationsForBroadcast: any[] | null = null;
    let shouldBroadcastAnnotation = false;
    const actionType = actionTypeValue ?? String(fallbackStreamType);
    if (hasAction && actionDescription) {
      const isScrollAction = actionType === 'scroll';
      const isUserInitiated = meta.source === 'user';

      // Skip annotation for user-initiated scrolls (interactive mode), but still apply metadata.
      if (isScrollAction && isUserInitiated) {
        verboseLog(
          `[LiveStreamControllerService] Skipping annotation for user-initiated scroll on ${resolvedStreamId}`
        );
      } else {
        const coordinates = this.extractClickCoordinates(meta);
        const isCoordinateAction = ['click', 'double_click', 'right_click', 'move_cursor'].includes(
          actionType
        );
        const rawReason = actionReason || actionDescription;
        const incomingReason = this.normalizeReason(rawReason);
        const lastReason = this.normalizeReason(lastAnnotation?.toolReason);
        if (
          incomingExecutionId &&
          lastExecutionId &&
          incomingExecutionId === lastExecutionId &&
          actionType === lastAnnotation?.action &&
          incomingReason === lastReason
        ) {
          if (hasMetadataUpdates) {
            this.streamStateRepository.updateStream(
              agentId,
              sessionId,
              resolvedStreamId,
              updatePayload
            );
          }
          return;
        }

        const capitalizedReason =
          rawReason && rawReason.length > 0
            ? rawReason.charAt(0).toUpperCase() + rawReason.slice(1)
            : rawReason;

        const annotation: any = {
          timestamp: now,
          toolReason: capitalizedReason,
          action: actionType,
          toolId: meta.toolId || meta.toolName || undefined,
          displayName: meta.displayName || undefined,
          executionId: meta.executionId || undefined,
        };
        if (isCoordinateAction && coordinates) {
          annotation.coordinates = coordinates;
        }

        const annotations = [...existingAnnotations, annotation].slice(-100);
        updatePayload.annotations = annotations;
        updatePayload.latestAnnotationTimestamp = now;
        annotationsForBroadcast = annotations;
        shouldBroadcastAnnotation = !isScrollAction;
      }
    }

    if (!Array.isArray(updatePayload.annotations) && !hasMetadataUpdates) {
      return;
    }

    // Update stream state with new annotation
    this.streamStateRepository.updateStream(agentId, sessionId, resolvedStreamId, updatePayload);

    if (!streamExisted) {
      return;
    }

    // Only broadcast annotation event for non-scroll actions
    // Scroll actions are too noisy and hide meaningful user actions
    if (shouldBroadcastAnnotation && annotationsForBroadcast) {
      const resolvedStreamType: ManagedStreamType =
        currentStream.streamType ||
        (currentStream.appId ? getStreamTypeFromAppId(currentStream.appId) : null) ||
        fallbackStreamType;
      await this.broadcastAnnotationEvent(
        agentId,
        sessionId,
        resolvedStreamId,
        resolvedStreamType,
        currentStream,
        { annotations: annotationsForBroadcast } // Pass the annotations list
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

    const tabSet = new Set(this.extractTabIdentifiers(metadata));
    const windowCandidates = this.extractWindowIdentifiers(metadata);
    const windowSet = new Set(windowCandidates);
    const bundleSet = new Set(this.extractBundleIdentifiers(metadata));
    const tabMatches: Array<{ streamId: string; updatedAt: number }> = [];
    const windowMatches: Array<{ streamId: string; updatedAt: number }> = [];
    const appMatches: Array<{ streamId: string; updatedAt: number }> = [];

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

      const updatedAt = typeof entry.updatedAt === 'number' ? entry.updatedAt : 0;
      const entryTabs = this.extractTabIdentifiers(entryMetadata);
      const hasTabMatch = tabSet.size > 0 && entryTabs.some(tabId => tabSet.has(tabId));
      if (hasTabMatch) {
        tabMatches.push({ streamId: candidateId, updatedAt });
        continue;
      }

      const entryWindows = this.extractWindowIdentifiers(entryMetadata);
      const hasWindowMatch =
        windowSet.size > 0 && entryWindows.some(windowId => windowSet.has(windowId));
      if (hasWindowMatch) {
        windowMatches.push({ streamId: candidateId, updatedAt });
        continue;
      }

      const entryBundles = this.extractBundleIdentifiers(entryMetadata);
      const hasAppMatch = bundleSet.size > 0 && entryBundles.some(bundle => bundleSet.has(bundle));
      if (hasAppMatch) {
        appMatches.push({ streamId: candidateId, updatedAt });
      }
    }

    return (
      this.pickMostRecentMatchingStreamId(tabMatches) ??
      this.pickMostRecentMatchingStreamId(windowMatches) ??
      this.pickMostRecentMatchingStreamId(appMatches) ??
      null
    );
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
      tabId: entry.tabId,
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
      'appId',
      'bundleID',
      'appBundleId',
      'applicationBundleId',
      'appIdentifier',
      'applicationIdentifier',
      'appId',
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

  private pickMostRecentMatchingStreamId(
    matches: Array<{ streamId: string; updatedAt: number }>
  ): string | null {
    if (!matches.length) {
      return null;
    }
    let best = matches[0];
    for (const candidate of matches) {
      if (candidate.updatedAt > best.updatedAt) {
        best = candidate;
      }
    }
    return best.streamId;
  }

  private extractTabIdentifiers(record?: Record<string, unknown> | null): string[] {
    if (!record) {
      return [];
    }
    const candidateKeys = [
      'tabId',
      'tabID',
      'tabIdentifier',
      'browserTabId',
      'targetTabId',
      'target_tab_id',
    ];
    const tabs = new Set<string>();
    for (const key of candidateKeys) {
      const value = (record as Record<string, unknown>)[key];
      const normalized = this.normalizeTabIdentifier(value);
      if (normalized) {
        tabs.add(normalized);
      }
    }
    return Array.from(tabs);
  }

  private normalizeTabIdentifier(value: unknown): string | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(Math.trunc(value));
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) {
        return null;
      }
      const match = trimmed.match(/tab:(\d+)/i);
      return match?.[1] ?? trimmed;
    }
    return null;
  }

  private extractWindowIdentifiers(record?: Record<string, unknown> | null): string[] {
    if (!record) {
      return [];
    }

    // Window-level dedupe fallback after tab-level match.
    const windowId = (record as Record<string, unknown>).windowId;
    if (windowId === undefined || windowId === null) {
      return [];
    }

    const normalized = this.normalizeWindowIdentifier(windowId);
    return normalized;
  }

  private normalizeWindowIdentifier(value: unknown): string[] {
    // Window ID is just the CGWindowNumber as string
    if (typeof value === 'number' && Number.isFinite(value)) {
      return [String(Math.trunc(value))];
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (/^\d+$/.test(trimmed)) {
        return [trimmed];
      }
      const patterns = [/window:(\d+)/i, /display:(\d+)/i];
      for (const pattern of patterns) {
        const match = trimmed.match(pattern);
        if (match?.[1]) {
          return [match[1]];
        }
      }
    }
    return [];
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
        tabId: streamSnapshot?.tabId ?? undefined,
        tabName: streamSnapshot?.tabName ?? undefined,
        captureTransport: streamSnapshot?.captureTransport,
        windowName: streamSnapshot?.windowName ?? identity.windowName,
        appIcon:
          typeof streamSnapshot?.appIcon !== 'undefined' ? streamSnapshot?.appIcon : undefined,
        timestamp: Date.now(),
        createdAt:
          (typeof streamSnapshot?.createdAt === 'number' &&
          Number.isFinite(streamSnapshot.createdAt)
            ? streamSnapshot.createdAt
            : undefined) ?? Date.now(),
        status: snapshotStatus ?? 'running',
        annotations: payload.annotations,
        latestAnnotationTimestamp:
          payload.annotations.length > 0
            ? (payload.annotations[payload.annotations.length - 1]?.timestamp ?? Date.now())
            : (streamSnapshot?.latestAnnotationTimestamp ?? null),
      };
      await this.publishEvent(agentId, sessionId, event);
    } catch (error) {
      console.warn(
        '[LiveStreamControllerService] Failed to broadcast live stream annotation event:',
        error
      );
    }
  }

  normalizeIdentifier(value: string | number | null | undefined): string | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value);
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
    return undefined;
  }

  deriveStreamIdentityHintsFromMetadata(
    args?: Record<string, any>,
    metadataSources?: Array<Record<string, any> | null | undefined>
  ): StreamIdentityHints {
    const sources = this.collectHintSources(args, metadataSources);
    if (!sources.length) {
      return {};
    }

    const appId =
      this.pickFirstString(sources, [
        'desktopAppleBundleId',
        'appBundleId',
        'appId',
        'appId',
        'targetAppId',
      ]) ?? null;
    const streamType =
      this.pickFirstString(sources, ['streamType', 'stream_type', 'type']) ??
      (appId ? getStreamTypeFromAppId(appId) : null);
    const streamId = this.pickFirstIdentifier(sources, ['streamId', 'streamID']);
    const windowId =
      this.pickFirstIdentifier(sources, [
        'windowId',
        'windowID',
        'windowIdentifier',
        'window',
        'browserID',
      ]) ?? null;
    const tabId =
      this.pickFirstIdentifier(sources, [
        'tabId',
        'tabID',
        'tabIdentifier',
        'browserTabId',
        'targetTabId',
        'target_tab_id',
      ]) ?? null;
    const tabName =
      this.pickFirstString(sources, ['tabName', 'tabTitle', 'pageTitle', 'title']) ?? null;
    const windowName =
      this.pickFirstString(sources, ['windowName', 'windowTitle', 'displayName', 'title']) ?? null;
    const displayId = this.pickFirstIdentifier(sources, [
      'displayId',
      'displayID',
      'display',
      'screenId',
      'screenID',
      'screen',
    ]);
    const screenIndex = this.pickFirstScreenIndex(sources) ?? null;

    return {
      streamId: streamId ?? null,
      appId,
      windowId,
      tabId,
      tabName,
      windowName,
      displayId,
      screenIndex,
      streamType,
    };
  }

  async findStreamForToolContext(params: {
    agentId: string;
    sessionId: string;
    normalizedToolId?: string;
    hints?: StreamIdentityHints;
  }): Promise<LiveStream | null> {
    const { agentId, sessionId } = params;
    if (!agentId || !sessionId) {
      return null;
    }

    let streams: LiveStream[] = [];
    try {
      const state = this.streamStateRepository.loadStateWithFrames(agentId, sessionId);
      streams = Object.values(state)
        .map(entry => (this.isValidLiveStreamEntry(entry) ? (entry as LiveStream) : null))
        .filter((entry): entry is LiveStream => Boolean(entry));
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to load stream state for ${sessionId}:`,
        error instanceof Error ? error.message : error
      );
      return null;
    }

    if (!streams.length) {
      return null;
    }

    const normalizedToolId = (params.normalizedToolId ?? '').trim();
    const hints = params.hints ?? {};

    return (
      this.findStreamMatchingHints(normalizedToolId, hints, streams) ??
      this.pickLatestStreamForTool(normalizedToolId, streams, hints)
    );
  }

  async getLatestVisualFrameForIdentity(params: {
    agentId: string;
    sessionId: string;
    streamId?: string | null;
    appId?: string | null;
    windowId?: string | number | null;
    tabId?: string | number | null;
    tabName?: string | null;
    windowName?: string | null;
    streamType?: LiveStreamType | string | null;
  }): Promise<{ frame: VisualFrame | null; stream: LiveStream | null; streamId: string | null }> {
    const { agentId, sessionId } = params;
    if (!agentId || !sessionId) {
      return { frame: null, stream: null, streamId: params.streamId ?? null };
    }

    let streams: LiveStream[] = [];
    try {
      const state = this.streamStateRepository.loadStateWithFrames(agentId, sessionId);
      streams = Object.values(state)
        .map(entry => (this.isValidLiveStreamEntry(entry) ? (entry as LiveStream) : null))
        .filter((entry): entry is LiveStream => Boolean(entry));
    } catch (error) {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to load stream state for ${sessionId}:`,
        error instanceof Error ? error.message : error
      );
      return { frame: null, stream: null, streamId: params.streamId ?? null };
    }

    if (!streams.length) {
      return { frame: null, stream: null, streamId: params.streamId ?? null };
    }

    const hints: StreamIdentityHints = {
      streamId: params.streamId ?? null,
      appId: params.appId ?? null,
      windowId: params.windowId ?? null,
      tabId: params.tabId ?? null,
      tabName: params.tabName ?? null,
      windowName: params.windowName ?? null,
      streamType: params.streamType ?? null,
    };
    const normalizedToolId = this.resolveToolIdForHints(hints);

    const stream =
      this.findStreamMatchingHints(normalizedToolId, hints, streams) ??
      this.pickLatestStreamForTool(normalizedToolId, streams, hints);

    const frame = this.extractLatestVisualFrame(stream);

    return {
      frame,
      stream: stream ?? null,
      streamId: stream?.streamId ?? hints.streamId ?? null,
    };
  }

  private collectHintSources(
    args?: Record<string, any>,
    metadataSources?: Array<Record<string, any> | null | undefined>
  ): Record<string, any>[] {
    const sources: Record<string, any>[] = [];
    const push = (value?: Record<string, any> | null | undefined) => {
      const normalized = this.trySanitizeRecord(value);
      if (normalized) {
        sources.push(normalized);
      }
    };

    if (Array.isArray(metadataSources)) {
      for (const source of metadataSources) {
        push(source);
      }
    }
    if (args && typeof args === 'object') {
      push(args);
    }
    return sources;
  }

  private trySanitizeRecord(value: unknown): Record<string, any> | null {
    if (value && typeof value === 'object') {
      return value as Record<string, any>;
    }
    return null;
  }

  private toIdentifierString(value: unknown): string | undefined {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(Math.trunc(value));
    }
    return undefined;
  }

  private pickFirstString(sources: Record<string, any>[], keys: string[]): string | undefined {
    for (const source of sources) {
      for (const key of keys) {
        const candidate = source[key];
        if (typeof candidate === 'string' && candidate.trim().length > 0) {
          return candidate.trim();
        }
      }
    }
    return undefined;
  }

  private pickFirstIdentifier(sources: Record<string, any>[], keys: string[]): string | undefined {
    for (const source of sources) {
      for (const key of keys) {
        if (key in source) {
          const candidate = this.toIdentifierString(source[key]);
          if (candidate) {
            return candidate;
          }
        }
      }
    }
    return undefined;
  }

  private pickFirstScreenIndex(sources: Record<string, any>[]): string | undefined {
    for (const source of sources) {
      const raw =
        source.screenIndex ?? source.screen_index ?? source.displayIndex ?? source.display_index;
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        return String(Math.max(1, Math.floor(raw)));
      }
      const identifier = this.toIdentifierString(raw);
      if (identifier) {
        return identifier;
      }
    }
    return undefined;
  }

  private isValidLiveStreamEntry(entry: unknown): entry is LiveStream {
    return Boolean(
      entry &&
      typeof entry === 'object' &&
      typeof (entry as Record<string, unknown>).streamId === 'string'
    );
  }

  private findStreamMatchingHints(
    normalizedToolId: string,
    hints: StreamIdentityHints,
    streams: LiveStream[]
  ): LiveStream | null {
    if (!streams.length) {
      return null;
    }

    const streamIdFromArgs = hints.streamId ?? undefined;
    const windowIdHint = this.toIdentifierString(hints.windowId);
    const tabIdHint = this.toIdentifierString(hints.tabId);
    const appIdHint =
      typeof hints.appId === 'string' && hints.appId.trim().length > 0
        ? hints.appId.trim().toLowerCase()
        : undefined;
    const normalizedTool = normalizedToolId.trim().toLowerCase();
    const hasExplicitStreamIdentityHint = Boolean(streamIdFromArgs || tabIdHint || windowIdHint);
    const isBrowserAppHint =
      typeof appIdHint === 'string' &&
      /(?:chrome|firefox|safari|edge|brave|opera)/i.test(appIdHint);
    const isBrowserToolHint =
      normalizedTool.includes('browser') || hints.streamType === 'browser' || isBrowserAppHint;
    const directByStreamId = streamIdFromArgs
      ? (streams.find(stream => stream.streamId === streamIdFromArgs) ?? null)
      : null;

    const tabMatches: LiveStream[] = [];
    const windowMatches: LiveStream[] = [];
    const appMatches: LiveStream[] = [];

    for (const stream of streams) {
      if (tabIdHint && (stream.tabId === tabIdHint || stream.windowId === tabIdHint)) {
        tabMatches.push(stream);
        continue;
      }
      if (windowIdHint && stream.windowId === windowIdHint) {
        windowMatches.push(stream);
        continue;
      }
      if (appIdHint && stream.appId?.toLowerCase() === appIdHint) {
        appMatches.push(stream);
      }
    }

    const pickLatest = (candidates: LiveStream[]): LiveStream | null => {
      if (!candidates.length) {
        return null;
      }
      candidates.sort((a, b) => this.getStreamUpdatedAt(b) - this.getStreamUpdatedAt(a));
      return candidates[0] ?? null;
    };

    const tabOrWindowMatch = pickLatest(tabMatches) ?? pickLatest(windowMatches);

    if (tabIdHint) {
      if (tabOrWindowMatch) {
        return tabOrWindowMatch;
      }
      if (isBrowserToolHint) {
        // Browser actions are tab-scoped; never fall back to stale window-level streamId.
        return null;
      }
    }

    if (directByStreamId) {
      return directByStreamId;
    }

    if (tabOrWindowMatch) {
      return tabOrWindowMatch;
    }

    if (isBrowserToolHint && !hasExplicitStreamIdentityHint) {
      return null;
    }

    return pickLatest(appMatches) ?? null;
  }

  private pickLatestStreamForTool(
    normalizedToolId: string,
    streams: LiveStream[],
    hints: StreamIdentityHints
  ): LiveStream | null {
    if (!streams.length) {
      return null;
    }

    const pickLatest = (predicate: (stream: LiveStream) => boolean) => {
      const candidates = streams.filter(predicate);
      if (!candidates.length) {
        return null;
      }
      candidates.sort((a, b) => this.getStreamUpdatedAt(b) - this.getStreamUpdatedAt(a));
      return candidates[0];
    };

    // If we have a specific streamId hint, use that directly
    if (hints.streamId) {
      const exactMatch = streams.find(stream => stream.streamId === hints.streamId);
      if (exactMatch) {
        return exactMatch;
      }
    }

    // No stream ID hint means no stream to show
    return null;
  }

  private getStreamUpdatedAt(stream: LiveStream): number {
    if (typeof (stream as any).updatedAt === 'number') {
      return (stream as any).updatedAt;
    }
    const frames = Array.isArray(stream.frames) ? stream.frames : [];
    for (let i = frames.length - 1; i >= 0; i -= 1) {
      const frame = frames[i];
      if (frame && typeof (frame as any).timestamp === 'number') {
        return (frame as any).timestamp;
      }
    }
    return 0;
  }

  private resolveToolIdForHints(hints: StreamIdentityHints): string {
    const normalizedAppId = hints.appId?.toLowerCase() ?? null;
    if (normalizedAppId === WELL_KNOWN_APP_IDS.TERMINAL || hints.streamType === 'terminal') {
      return 'p1_terminal_view_application';
    }
    if (normalizedAppId === 'com.apple.photos' || normalizedAppId === 'microsoft.windows.photos') {
      return 'p1_photos';
    }
    // Any bundle ID (including browsers like com.google.Chrome) is controlled through desktop.
    if (normalizedAppId && normalizedAppId !== WELL_KNOWN_APP_IDS.DESKTOP) {
      return hints.streamType === 'browser' ? 'p1_codex_browser' : 'p1_codex_computer';
    }
    return hints.streamType === 'browser' ? 'p1_codex_browser' : 'p1_codex_computer';
  }

  private extractLatestVisualFrame(stream: LiveStream | null | undefined): VisualFrame | null {
    if (!stream || !Array.isArray(stream.frames)) {
      return null;
    }
    for (let i = stream.frames.length - 1; i >= 0; i -= 1) {
      const frame = stream.frames[i];
      if (frame && (frame as VisualFrame).type === 'visual') {
        return frame as VisualFrame;
      }
    }
    return null;
  }

  async finalizeSessionBeforeCancel(options: FinalizeSessionBeforeCancelOptions): Promise<void> {
    const {
      sessionId,
      agentId,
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

    // Run finalization synchronously to ensure it completes before terminal/browser sessions are closed
    await this.performFullSessionFinalization({
      sessionId,
      agentId: resolvedAgentId,
      desktopService,
      desktopCapturerService,
      terminalService,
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
    const { sessionId, agentId, desktopService, desktopCapturerService, terminalService } = options;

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

    await this.promoteBrowserStreamsToReplay(agentId, sessionId).catch(error => {
      console.warn(
        `⚠️ [LiveStreamControllerService] Failed to finalize browser session ${sessionId}:`,
        error
      );
    });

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
      const sanitizedStreamId = this.sanitizeBrowserStreamIdForPath(streamId);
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
        ['sessions', sessionId, 'live-streams', sanitizedStreamId, 'frames'],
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
        const aglitSessionUrl = `${APP_SCHEME}://session/sessions/${sessionId}/live-streams/${encodeURIComponent(
          sanitizedStreamId
        )}/frames/${destFilename}`;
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
        for (const windowId of terminalIds) {
          try {
            const backlog = await terminalService.getTerminalBacklogSnapshot(
              windowId,
              sessionId,
              agentId
            );
            verboseLog(`🔍 [LiveStreamControllerService] Got backlog for ${windowId}:`, {
              backlogLength: backlog?.length ?? 0,
              hasBacklog: Boolean(backlog && backlog.trim().length > 0),
            });
            if (backlog && backlog.trim().length > 0) {
              terminalBacklogs.set(windowId, backlog);
            }
          } catch (terminalError) {
            console.warn(
              `⚠️ [LiveStreamControllerService] Failed to capture terminal backlog for ${windowId}:`,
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

      if (entry.appId === WELL_KNOWN_APP_IDS.CHAT) {
        this.streamStateRepository.updateStream(agentId, sessionId, streamId, {
          status: 'ended',
          updatedAt: Date.now(),
        });
        continue;
      }

      // Handle terminal streams specially with backlog
      if (streamType === 'terminal') {
        // Extract terminal ID from windowId or streamId
        const terminalService = container.resolve<TerminalService>('TerminalService');
        let windowId = entry.windowId || streamId.split(':').pop();
        windowId = terminalService.normalizeTerminalId(windowId || streamId);

        verboseLog(`🔍 [LiveStreamControllerService] Finalizing terminal stream ${streamId}:`, {
          windowId,
          hasBacklog: Boolean(terminalBacklogs.get(windowId)),
          backlogLength: terminalBacklogs.get(windowId)?.length ?? 0,
        });

        // Check if terminal has frames (content)
        const hasFrames = Array.isArray(entry.frames) && entry.frames.length > 0;
        const hasBacklog = terminalBacklogs.has(windowId);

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

        const backlog = windowId ? terminalBacklogs.get(windowId) : undefined;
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
      const relativeDir = path.join('terminal-assets');
      const directory = this.storageManager.getFullFilePath(['sessions', sessionId, relativeDir], {
        ensureDirectory: true,
      });

      const fileName = `${streamId}.ansi`;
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
    return `/session-assets/sessions/${encodedSession}/${encodedSegments.join('/')}`;
  }

  private resolveTurnIndex(agentId: string, sessionId: string, timestampMs: number): number | null {
    try {
      const sessionPath = this.storageManager.getFullFilePath(['sessions', sessionId], {
        ensureDirectory: false,
      });

      if (!fs.existsSync(sessionPath)) {
        return null;
      }

      const timelineMtime = getSessionTimelineLastModified(sessionPath);
      const cacheKey = `${agentId}:${sessionId}`;
      let cache = this.turnCache.get(cacheKey);

      if (!cache || cache.mtime !== timelineMtime) {
        const turns = readSessionUserTurnTimestamps(sessionPath).map(timestamp => ({ timestamp }));
        cache = { mtime: timelineMtime, turns };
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
      const sessionPath = storageManager.getFullFilePath(['sessions', sessionId], {
        ensureParent: false,
      });
      if (!fs.existsSync(sessionPath)) {
        return null;
      }
      return readSessionAgentIdFromPath(sessionPath);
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
