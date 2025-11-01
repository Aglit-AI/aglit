import { inject, injectable } from 'tsyringe';

import {
  extractTerminalText,
  resolveTerminalStreamContext,
  sanitizeStreamId,
} from '../../utils/stream-snapshot-utils';
import { FileStorageManager } from '../core/file-storage-manager';
import { deriveDesktopStreamId } from '../provider-invocation/execution/utils/tool-event-utils';
import { DesktopService } from '../tool/first-party-providers/desktop/desktop-service';
import { LiveStreamStateService } from './live-stream-state-service';
import { SessionReplayService } from './session-replay-service';

interface LiveStreamPersistenceContext {
  agentId: string;
  sessionId: string;
  event: Record<string, any>;
  storageManager: FileStorageManager;
  desktopService?: DesktopService;
  markTerminalStreamEnabled: (sessionId: string, streamId: string) => boolean;
  markTerminalStreamDisabled: (sessionId: string, streamId: string) => boolean;
  safeWrite: (event: Record<string, unknown>) => void;
}

@injectable()
export class LiveStreamPersistenceService {
  constructor(
    @inject(LiveStreamStateService)
    private readonly liveStreamStateService: LiveStreamStateService,
    @inject(SessionReplayService)
    private readonly sessionReplayService: SessionReplayService
  ) {}

  async processEvent(context: LiveStreamPersistenceContext): Promise<void> {
    const {
      agentId,
      sessionId,
      event,
      desktopService,
      markTerminalStreamEnabled,
      markTerminalStreamDisabled,
      safeWrite,
    } = context;

    const eventType = typeof event?.type === 'string' ? event.type : null;
    if (!eventType) {
      return;
    }

    try {
      if (eventType === 'browser_stream_frame') {
        const payload = (event as any).data ?? event;
        setImmediate(() => {
          try {
            const streamId = `${sessionId}:browser`;
            const label =
              typeof payload?.toolName === 'string' && payload.toolName ? payload.toolName : 'Browser';
            const frameData =
              typeof payload?.frame === 'string' ? payload.frame : payload?.data;
            const format = typeof payload?.format === 'string' ? payload.format : 'jpeg';
            const assetInfo =
              typeof frameData === 'string'
                ? this.liveStreamStateService.persistFrameAsset(
                    agentId,
                    sessionId,
                    streamId,
                    format,
                    frameData
                  )
                : null;
            if (assetInfo) {
              const baseMetadata =
                payload?.metadata && typeof payload.metadata === 'object'
                  ? { ...(payload.metadata as Record<string, unknown>) }
                  : {};
              if (assetInfo.localPath) {
                (baseMetadata as Record<string, unknown>).localPath = assetInfo.localPath;
              }

              this.liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
                streamType: 'browser',
                title: label,
                status: 'running',
                updatedAt: Date.now(),
                media: {
                  kind: format.startsWith('video') ? 'video' : 'image',
                  path: assetInfo.path,
                  mimeType: assetInfo.mimeType,
                  label,
                  metadata: Object.keys(baseMetadata).length > 0 ? baseMetadata : null,
                },
                interaction: {
                  actions: ['hover', 'click', 'scroll', 'type'],
                  target: 'browser',
                  requiresFocus: true,
                },
              });
            }
          } catch (error) {
            console.warn(
              `⚠️ [LiveStreamPersistence] Failed to persist browser frame for ${sessionId}:`,
              error
            );
          }
        });
      } else if (eventType === 'desktop_stream_begin') {
        const payload = (event as any).data ?? event;
        const payloadStreamId =
          typeof payload?.streamId === 'string' && payload.streamId.trim().length > 0
            ? payload.streamId.trim()
            : null;
        const streamId = payloadStreamId
          ? payloadStreamId
          : deriveDesktopStreamId(sessionId, payload as Record<string, unknown>);
        const label =
          typeof payload?.windowIndex === 'number'
            ? `Desktop ${payload.windowIndex + 1}`
            : 'Desktop Stream';
        const metadata: Record<string, unknown> = {
          statusMessage: 'Desktop stream starting',
          streamId,
          desktopStreamMode: 'desktop',
          streamLabel: label,
          streamKind: 'desktop',
        };
        if (payload?.windowId !== undefined) {
          metadata.windowId = payload.windowId;
        }
        if (payload?.windowIndex !== undefined) {
          metadata.windowIndex = payload.windowIndex;
        }
        if (payload?.windowNumber !== undefined) {
          metadata.windowNumber = payload.windowNumber;
        }
        if (payload?.totalWindows !== undefined) {
          metadata.totalWindows = payload.totalWindows;
        }
        if (payload?.bounds !== undefined) {
          metadata.bounds = payload.bounds;
        }
        const connectionLabel = label.toLowerCase().endsWith('stream')
          ? label
          : `${label} stream`;
        this.liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
          streamType: 'desktop',
          title: label,
          status: 'running',
          updatedAt: Date.now(),
          media: {
            kind: 'text',
            text: `Connecting to ${connectionLabel}…`,
            label,
            format: 'plain',
            metadata,
          },
          interaction: {
            actions: ['click', 'scroll', 'type'],
            target: 'desktop',
            requiresFocus: true,
          },
        });
      } else if (eventType === 'desktop_stream_frame') {
        const payload = (event as any).data ?? event;
        setImmediate(() => {
          try {
            const payloadStreamId =
              typeof payload?.streamId === 'string' && payload.streamId.trim().length > 0
                ? payload.streamId.trim()
                : null;
            const streamId = payloadStreamId
              ? payloadStreamId
              : deriveDesktopStreamId(sessionId, payload as Record<string, unknown>);
            const label =
              typeof payload?.windowIndex === 'number'
                ? `Desktop ${payload.windowIndex + 1} Stream`
                : 'Desktop Stream';
            const frameData =
              typeof payload?.frame === 'string' ? payload.frame : payload?.data;
            const format = typeof payload?.format === 'string' ? payload.format : 'jpeg';
            const assetInfo =
              typeof frameData === 'string'
                ? this.liveStreamStateService.persistFrameAsset(
                    agentId,
                    sessionId,
                    streamId,
                    format,
                    frameData
                  )
                : null;
            if (assetInfo) {
              const baseMetadata =
                payload?.metadata && typeof payload.metadata === 'object'
                  ? { ...(payload.metadata as Record<string, unknown>) }
                  : {};
              (baseMetadata as Record<string, unknown>).streamId = streamId;
              baseMetadata.streamKind = 'desktop';
              baseMetadata.streamLabel = label;
              baseMetadata.desktopStreamMode = 'desktop';
              if (assetInfo.localPath) {
                (baseMetadata as Record<string, unknown>).localPath = assetInfo.localPath;
              }

              this.liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
                streamType: 'desktop',
                title: label,
                status: 'running',
                updatedAt: Date.now(),
                media: {
                  kind: format.startsWith('video') ? 'video' : 'image',
                  path: assetInfo.path,
                  mimeType: assetInfo.mimeType,
                  label,
                  metadata: Object.keys(baseMetadata).length > 0 ? baseMetadata : null,
                },
                interaction: {
                  actions: ['click', 'scroll', 'type'],
                  target: 'desktop',
                  requiresFocus: true,
                },
              });
            }
          } catch (error) {
            console.warn(
              `⚠️ [LiveStreamPersistence] Failed to persist desktop frame for ${sessionId}:`,
              error
            );
          }
        });
      } else if (eventType === 'annotation_stream') {
        const payload = (event as any).data ?? event;
        const rawAnnotationId =
          typeof payload?.annotationId === 'string' && payload.annotationId.trim().length > 0
            ? payload.annotationId.trim()
            : `annotation_${Date.now()}`;
        const streamId = `${sessionId}:annotation_${sanitizeStreamId(rawAnnotationId)}`;
        const label =
          typeof payload?.label === 'string' && payload.label.trim().length > 0
            ? payload.label.trim()
            : typeof payload?.text === 'string' && payload.text.trim().length > 0
              ? payload.text.trim()
              : 'Annotation';
        const metadata: Record<string, unknown> = {
          annotationId: rawAnnotationId,
          statusMessage: 'Annotation captured',
        };
        if (payload?.assetPath) {
          metadata.assetPath = payload.assetPath;
        }
        if (payload?.annotatedAssetPath) {
          metadata.annotatedAssetPath = payload.annotatedAssetPath;
        }
        if (payload?.boundingBox) {
          metadata.boundingBox = payload.boundingBox;
        }
        if (payload?.normalizedBoundingBox) {
          metadata.normalizedBoundingBox = payload.normalizedBoundingBox;
        }
        if (payload?.imageWidth !== undefined) {
          metadata.imageWidth = payload.imageWidth;
        }
        if (payload?.imageHeight !== undefined) {
          metadata.imageHeight = payload.imageHeight;
        }
        if (payload?.timestamp) {
          metadata.timestamp = payload.timestamp;
        }

        const imageDataUrl =
          typeof payload?.imageDataUrl === 'string' && payload.imageDataUrl.trim().length > 0
            ? payload.imageDataUrl.trim()
            : null;
        if (imageDataUrl) {
          metadata.imageDataUrl = imageDataUrl;
        }

        this.liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
          streamType: 'annotation',
          title: label,
          status: 'running',
          updatedAt: Date.now(),
          media: {
            kind: 'text',
            text: `${label} annotation ready`,
            label,
            format: 'plain',
            metadata,
          },
          interaction: null,
        });
      } else if (eventType === 'browser_stream_end') {
        const payload = (event as any).data ?? event;
        const reason =
          typeof payload?.reason === 'string' && payload.reason.trim().length > 0
            ? payload.reason.trim()
            : null;
        const streamId = `${sessionId}:browser`;
        const existingState = this.liveStreamStateService.loadState(agentId, sessionId)[streamId];
        const existingMedia =
          existingState && typeof existingState.media === 'object'
            ? (existingState.media as Record<string, unknown>)
            : null;
        const label =
          (typeof payload?.toolName === 'string' && payload.toolName.trim().length > 0
            ? payload.toolName.trim()
            : null) ??
          (typeof existingState?.title === 'string' && existingState.title.trim().length
            ? existingState.title.trim()
            : null) ??
          'Browser';
        const statusMessage =
          reason === 'error' ? 'Browser stream ended due to an error.' : null;
        let recordingInfo: { recordingPath?: string; thumbnailPath?: string } | null = null;
        if (desktopService && agentId) {
          try {
            recordingInfo = await desktopService.ensureDesktopRecordingAssetsFromImage(
              sessionId,
              agentId,
              streamId,
              null,
              {}
            );
          } catch (error) {
            console.warn(
              `⚠️ [LiveStreamPersistence] Failed to finalize browser recording for ${sessionId}:`,
              error
            );
          }
        }

        this.sessionReplayService.persistReplaySnapshot({
          agentId,
          sessionId,
          streamId,
          streamType: 'browser',
          title: label,
          status: reason === 'error' ? 'error' : 'ended',
          statusMessage: statusMessage ?? undefined,
          recordingPath: recordingInfo?.recordingPath ?? null,
          thumbnailPath: recordingInfo?.thumbnailPath ?? null,
          existingMedia,
        });
      } else if (eventType === 'desktop_stream_end') {
        const payload = (event as any).data ?? event;
        const payloadStreamId =
          typeof payload?.streamId === 'string' && payload.streamId.trim().length > 0
            ? payload.streamId.trim()
            : null;
        const streamId = payloadStreamId
          ? payloadStreamId
          : deriveDesktopStreamId(sessionId, payload as Record<string, unknown>);
        const desktopIndex =
          typeof payload?.windowIndex === 'number'
            ? payload?.windowIndex + 1
            : typeof payload?.windowNumber === 'number'
              ? payload.windowNumber
              : null;
        const label = desktopIndex ? `Desktop ${desktopIndex}` : 'Desktop Stream';
        const reason =
          typeof payload?.reason === 'string' && payload.reason.trim().length > 0
            ? payload.reason.trim()
            : null;
        const message =
          typeof payload?.message === 'string' && payload.message.trim().length > 0
            ? payload.message.trim()
            : reason === 'window_not_found'
              ? 'Desktop stream ended because no windows were available.'
              : reason === 'error'
                ? 'Desktop stream ended due to an error.'
                : 'Desktop stream ended.';
        const existingState = this.liveStreamStateService.loadState(agentId, sessionId)[streamId];
        const existingMedia =
          existingState && typeof existingState.media === 'object'
            ? (existingState.media as Record<string, unknown>)
            : null;

        this.sessionReplayService.persistReplaySnapshot({
          agentId,
          sessionId,
          streamId,
          streamType: 'desktop',
          title: label,
          status: reason === 'error' || reason === 'window_not_found' ? 'error' : 'ended',
          // statusMessage: message,
          existingMedia,
        });
      } else if (eventType === 'tool_start') {
        const payloadData = (event as any)?.data ?? {};
        const toolName =
          typeof payloadData?.toolName === 'string' ? payloadData.toolName : null;
        const terminalContext = resolveTerminalStreamContext(sessionId, payloadData);

        if (terminalContext) {
          const { streamId, title, metadata } = terminalContext;
          const streamMetadata = { ...metadata };
          if (!payloadData.metadata || typeof payloadData.metadata !== 'object') {
            payloadData.metadata = {};
          }
          Object.assign(
            payloadData.metadata as Record<string, unknown>,
            streamMetadata
          );
          (payloadData.metadata as Record<string, unknown>).streamId = streamId;
          if (
            typeof payloadData.terminalSessionId !== 'string' &&
            typeof streamMetadata.terminalSessionId === 'string'
          ) {
            payloadData.terminalSessionId = streamMetadata.terminalSessionId as string;
          }
          const hasInteractiveTerminalSession =
            typeof streamMetadata.terminalSessionId === 'string' &&
            streamMetadata.terminalSessionId.trim().length > 0;

          if (hasInteractiveTerminalSession) {
            this.liveStreamStateService.persistLiveStreamSnapshot(
              agentId,
              sessionId,
              streamId,
              {
                streamType: 'terminal',
                title,
                status: 'running',
                updatedAt: Date.now(),
                media: {
                  kind: 'text',
                  text: `🔌 ${toolName || 'Terminal stream ready'}`,
                  label: title,
                  format: 'plain',
                  metadata: Object.keys(streamMetadata).length > 0 ? streamMetadata : null,
                },
                interaction: {
                  actions: ['type'],
                  target: 'terminal',
                  requiresFocus: true,
                },
              }
            );
            const enableMetadata =
              Object.keys(streamMetadata).length > 0 ? streamMetadata : null;
            if (markTerminalStreamEnabled(sessionId, streamId)) {
              safeWrite({
                type: 'terminal_stream_enable',
                data: {
                  sessionId,
                  streamId,
                  terminalSessionId: streamMetadata.terminalSessionId,
                  metadata: enableMetadata,
                },
              });
            }
          }
        }
      } else if (eventType === 'terminal_stream_disable') {
        const payloadData = (event as any)?.data ?? {};
        const terminalContext = resolveTerminalStreamContext(sessionId, payloadData);

        if (terminalContext) {
          const { streamId, title, metadata } = terminalContext;
          const streamMetadata = { ...metadata };
          const disableMetadata =
            Object.keys(streamMetadata).length > 0 ? streamMetadata : null;
          if (markTerminalStreamDisabled(sessionId, streamId)) {
            const exitMessage =
              typeof payloadData?.reason === 'string' &&
              payloadData.reason.trim().toLowerCase() === 'error'
                ? 'Terminal stream encountered an error.'
                : 'Terminal exited.';

            const existingState = this.liveStreamStateService.loadState(agentId, sessionId);
            const existingSnapshot = existingState[streamId];
            const existingText =
              existingSnapshot &&
              existingSnapshot.media &&
              existingSnapshot.media.kind === 'text' &&
              typeof existingSnapshot.media.text === 'string'
                ? existingSnapshot.media.text
                : '';

            const combinedText = existingText
              ? `${existingText.trimEnd()}\n${exitMessage}`
              : exitMessage;

            const status =
              typeof payloadData?.reason === 'string' &&
              payloadData.reason.trim().toLowerCase() === 'error'
                ? 'error'
                : 'ended';

            const finalMedia: Record<string, unknown> = {
              kind: 'text',
              text: combinedText,
              label: title,
              format: 'plain',
              metadata: disableMetadata,
            };

            this.sessionReplayService.persistReplaySnapshot({
              agentId,
              sessionId,
              streamId,
              streamType: 'terminal',
              title,
              status,
              statusMessage: exitMessage,
              existingMedia: finalMedia,
            });

            safeWrite({
              type: 'terminal_stream_disable',
              data: {
                sessionId,
                streamId,
                terminalSessionId: streamMetadata.terminalSessionId,
                metadata: disableMetadata,
                reason:
                  typeof payloadData?.reason === 'string'
                    ? payloadData.reason
                    : 'session_closed',
                exitMessage,
              },
            });
          }
        }
      } else if (eventType === 'terminal_stream_data') {
        const payloadData = (event as any)?.data ?? {};
        const terminalContext = resolveTerminalStreamContext(sessionId, payloadData);
        if (!terminalContext) {
          return;
        }
        const { streamId, title, metadata } = terminalContext;
        const streamMetadata = { ...metadata };
        const textOutput = extractTerminalText(payloadData);
        if (!textOutput) {
          return;
        }

        this.liveStreamStateService.persistLiveStreamSnapshot(
          agentId,
          sessionId,
          streamId,
          {
            streamType: 'terminal',
            title,
            status: 'running',
            updatedAt: Date.now(),
            media: {
              kind: 'text',
              text: textOutput,
              label: title,
              format: 'plain',
              metadata: Object.keys(streamMetadata).length > 0 ? streamMetadata : null,
            },
            interaction: {
              actions: ['type'],
              target: 'terminal',
              requiresFocus: true,
            },
          }
        );
      }
    } catch (persistError) {
      console.warn('⚠️ [LiveStreamPersistence] Failed to persist live stream snapshot:', persistError);
    }
  }
}
