import { inject, injectable } from 'tsyringe';

import { DesktopService } from '../tool/first-party-providers/desktop/desktop-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { LiveStreamStateService } from './live-stream-state-service';
import { buildReplaySnapshot } from '../../streams/replay-snapshot';
import {
  extractTerminalText,
  resolveTerminalStreamContext,
  sanitizeStreamId,
} from '../../utils/stream-snapshot-utils';
import { deriveDesktopStreamId } from '../provider-invocation/execution/utils/tool-event-utils';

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
    private readonly liveStreamStateService: LiveStreamStateService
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
                toolName: label,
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
          typeof payload?.appName === 'string' && payload.appName
            ? payload.appName
            : typeof payload?.windowTitle === 'string' && payload.windowTitle
              ? payload.windowTitle
              : 'App Stream';
        const metadata: Record<string, unknown> = {
          statusMessage: 'App stream starting',
          streamId,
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
        this.liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
          streamType: 'app',
          title: label,
          toolName:
            typeof payload?.toolName === 'string' && payload.toolName ? payload.toolName : label,
          status: 'running',
          updatedAt: Date.now(),
          media: {
            kind: 'text',
            text: `Connecting to ${label} stream…`,
            label,
            format: 'plain',
            metadata,
          },
          interaction: {
            actions: ['click', 'scroll', 'type'],
            target: 'app',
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
              typeof payload?.appName === 'string' && payload.appName
                ? payload.appName
                : typeof payload?.windowName === 'string' && payload.windowName
                  ? payload.windowName
                  : 'App Stream';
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
              if (assetInfo.localPath) {
                (baseMetadata as Record<string, unknown>).localPath = assetInfo.localPath;
              }

              this.liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
                streamType: 'app',
                title: label,
                toolName:
                  typeof payload?.toolName === 'string' ? payload.toolName : label,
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
                  target: 'app',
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
          toolName: label,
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

        const snapshotResult = buildReplaySnapshot({
          streamType: 'browser',
          title: label,
          toolName: label,
          statusWithoutRecording: reason === 'error' ? 'error' : 'ended',
          statusMessage: statusMessage ?? undefined,
          reason: reason ?? null,
          recordingInfo: recordingInfo ?? undefined,
          existingMedia,
          extraMetadata: {
            ...(statusMessage ? { statusMessage } : {}),
            reason: reason ?? null,
          },
        });

        this.liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
          ...snapshotResult.update,
        });

        if (statusMessage) {
          safeWrite({
            type: 'browser_stream_status',
            data: {
              sessionId,
              streamId,
              statusMessage,
              reason,
            },
          });
        }
      } else if (eventType === 'desktop_stream_end') {
        const payload = (event as any).data ?? event;
        const payloadStreamId =
          typeof payload?.streamId === 'string' && payload.streamId.trim().length > 0
            ? payload.streamId.trim()
            : null;
        const streamId = payloadStreamId
          ? payloadStreamId
          : deriveDesktopStreamId(sessionId, payload as Record<string, unknown>);
        const label =
          typeof payload?.appName === 'string' && payload.appName
            ? payload.appName
            : typeof payload?.windowName === 'string' && payload.windowName
              ? payload.windowName
              : typeof payload?.toolName === 'string' && payload.toolName
                ? payload.toolName
                : 'App Stream';
        const reason =
          typeof payload?.reason === 'string' && payload.reason.trim().length > 0
            ? payload.reason.trim()
            : null;
        const message =
          typeof payload?.message === 'string' && payload.message.trim().length > 0
            ? payload.message.trim()
            : reason === 'window_not_found'
              ? 'App stream ended because no windows were available.'
              : reason === 'error'
                ? 'App stream ended due to an error.'
                : 'App stream ended.';
        this.liveStreamStateService.persistLiveStreamSnapshot(agentId, sessionId, streamId, {
          streamType: 'app',
          title: label,
          toolName:
            typeof payload?.toolName === 'string' && payload.toolName ? payload.toolName : label,
          status: reason === 'error' || reason === 'window_not_found' ? 'error' : 'ended',
          updatedAt: Date.now(),
          media: {
            kind: 'text',
            text: message,
            label,
            format: 'plain',
            metadata: {
              statusMessage: message,
              reason,
              streamId,
              windowId: payload?.windowId ?? null,
              windowIndex: payload?.windowIndex ?? null,
              windowNumber: payload?.windowNumber ?? null,
              windowCount: payload?.windowCount ?? null,
            },
          },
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
                toolName: toolName || title,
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
                  toolName: toolName || title,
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
          const toolName =
            typeof payloadData?.toolName === 'string' ? payloadData.toolName : null;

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

            const persistedMetadata = disableMetadata ? { ...disableMetadata } : {};
            persistedMetadata.statusMessage = exitMessage;
            persistedMetadata.reason =
              typeof payloadData?.reason === 'string'
                ? payloadData.reason
                : 'session_closed';

            this.liveStreamStateService.persistLiveStreamSnapshot(
              agentId,
              sessionId,
              streamId,
              {
                streamType: 'terminal',
                title,
                toolName: toolName || title,
                status:
                  typeof payloadData?.reason === 'string' &&
                  payloadData.reason.trim().toLowerCase() === 'error'
                    ? 'error'
                    : 'ended',
                updatedAt: Date.now(),
                media: {
                  kind: 'text',
                  text: combinedText,
                  label: title,
                  format: 'plain',
                  metadata:
                    Object.keys(persistedMetadata).length > 0 ? persistedMetadata : null,
                },
                interaction: null,
              }
            );

            safeWrite({
              type: 'terminal_stream_disable',
              data: {
                sessionId,
                streamId,
                toolName: toolName || title,
                terminalSessionId: streamMetadata.terminalSessionId,
                reason: 'session_closed',
                metadata: disableMetadata,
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
            toolName:
              typeof payloadData?.toolName === 'string' ? payloadData.toolName : title,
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
