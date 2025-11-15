import { inject, injectable } from 'tsyringe';
import { LiveStreamStateService } from './live-stream-state-service';
import { LiveStreamBroadcaster } from './live-stream-broadcaster';
import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';

/**
 * Service for annotating live streams with action descriptions
 * Displays text below app/desktop/browser streams similar to terminal command display
 */
@injectable()
export class LiveStreamActionService {
  constructor(
    @inject(LiveStreamStateService)
    private liveStreamStateService: LiveStreamStateService,
    @inject(LiveStreamBroadcaster)
    private liveStreamBroadcaster: LiveStreamBroadcaster
  ) {}

  /**
   * Annotate a live stream with an action description
   * The annotation will appear as text below the stream preview
   */
  async annotateLiveStreamWithAction(
    agentId: string,
    sessionId: string,
    streamId: string,
    toolResult: {
      _meta?: Record<string, any>;
    }
  ): Promise<void> {
    console.log(
      `[LiveStreamActionService] annotateLiveStreamWithAction called for streamId: ${streamId}, action: ${toolResult._meta?.action}`
    );

    if (!toolResult._meta?.action) {
      return;
    }

    const actionDescription = this.buildActionDescription(
      toolResult._meta.action,
      toolResult._meta
    );

    if (!actionDescription) {
      return;
    }

    // Get current stream state
    const state = this.liveStreamStateService.loadState(agentId, sessionId);
    let currentStream = state[streamId];

    const streamExisted = Boolean(currentStream);

    if (!currentStream) {
      // Stream may not exist yet if the first tool finishes before the screencast starts.
      // In that case, create a metadata-only placeholder so the annotation is persisted,
      // but avoid fabricating thumbnail/media data that would spawn a phantom stream.
      console.log(
        `[LiveStreamActionService] Stream ${streamId} not found; creating metadata placeholder for annotation`
      );

      // Infer stream type from streamId for better diagnostics.
      const streamType = streamId.includes(':app_')
        ? 'app'
        : streamId.includes(':desktop')
          ? 'desktop'
          : streamId.includes(':browser')
            ? 'browser'
            : 'other';

      const windowTitle =
        typeof toolResult._meta?.windowTitle === 'string' && toolResult._meta.windowTitle.trim()
          ? toolResult._meta.windowTitle.trim()
          : null;

      currentStream = {
        streamId,
        streamType,
        title: windowTitle || `${streamType.charAt(0).toUpperCase() + streamType.slice(1)} Stream`,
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
      };
    }

    // Check if the annotation is the same as what's already there (avoid redundant updates)
    const currentStatusMessage = currentStream.media?.metadata?.statusMessage;
    if (currentStatusMessage === actionDescription) {
      console.log(`[LiveStreamActionService] Annotation unchanged, skipping update`);
      return;
    }

    console.log(
      `[LiveStreamActionService] Updating stream ${streamId} with annotation: ${actionDescription}`
    );

    const now = Date.now();
    const annotationMetadata =
      toolResult._meta?.annotation && typeof toolResult._meta.annotation === 'object'
        ? toolResult._meta.annotation
        : undefined;

    const actionData = {
      type: toolResult._meta.action,
      timestamp: now,
      coordinates: this.extractClickCoordinates(toolResult._meta),
      description: actionDescription,
    };

    // Get existing action history
    const existingActions = Array.isArray(currentStream.media?.metadata?.actionHistory)
      ? currentStream.media.metadata.actionHistory
      : [];

    // Append new action to history (keep last 100 actions to avoid unbounded growth)
    const actionHistory = [...existingActions, actionData].slice(-100);

    console.log(
      `[LiveStreamActionService] Action history now has ${actionHistory.length} entries. Latest: ${JSON.stringify(actionData)}`
    );

    // Update stream metadata with action annotation
    await this.liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
      ...currentStream,
      updatedAt: now,
      media: {
        ...currentStream.media,
        metadata: {
          ...currentStream.media?.metadata,
          statusMessage: actionDescription,
          lastAction: actionData,
          actionHistory, // Store full history for frame scrubbing
          ...(annotationMetadata ? { annotation: annotationMetadata } : {}),
        },
      },
    });

    console.log(
      `[LiveStreamActionService] Successfully persisted annotation to disk for streamId: ${streamId}`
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

  /**
   * Clear action annotation from a live stream
   */
  async clearStreamAnnotation(agentId: string, sessionId: string, streamId: string): Promise<void> {
    const state = this.liveStreamStateService.loadState(agentId, sessionId);
    const currentStream = state[streamId];

    if (!currentStream) {
      return;
    }

    await this.liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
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

  /**
   * Build human-readable action description
   */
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
        // Truncate long text
        const maxLength = 60;
        const displayText = text.length > maxLength ? `${text.substring(0, maxLength)}...` : text;
        // Show escaped special characters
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
        // Show first line only, truncated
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
        // Truncate long URLs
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

      case 'select_menu':
      case 'select_menu_items': {
        const { items, item } = meta;
        const menuItems = items || (item ? [item] : null);
        if (!menuItems || !Array.isArray(menuItems) || menuItems.length === 0) {
          return 'Selected menu item';
        }
        const menuPath = menuItems.join(' → ');
        const maxLength = 60;
        const displayPath =
          menuPath.length > maxLength ? `${menuPath.substring(0, maxLength)}...` : menuPath;
        return `Selected: ${displayPath}`;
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

  /**
   * Extract click coordinates for overlay display
   */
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
      await this.liveStreamBroadcaster.publish(agentId, sessionId, event);
    } catch (error) {
      console.warn(
        '[LiveStreamActionService] Failed to broadcast live stream annotation event:',
        error
      );
    }
  }
}
