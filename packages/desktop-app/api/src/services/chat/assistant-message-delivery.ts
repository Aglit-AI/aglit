import { FileStorageManager } from '../core/file-storage-manager';
import { emitEventToSession } from './chat-orchestrator-service';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import {
  appendSessionTimelineEntry,
  ensureSessionTimeline,
  readRecentSessionTimelineEntries,
  type SessionTimelineLogEntry,
} from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';

type AssistantTimelineProof = {
  assetUri: string;
  mimeType?: string;
  thumbnailAssetUri?: string;
  caption?: string;
};

type DeliverAssistantTimelineMessageOptions = {
  employeeId?: string;
  sessionId?: string;
  content: string;
  source: string;
  metadata?: Record<string, unknown>;
  proof?: AssistantTimelineProof;
};

const assistantTimelineStorageManager = new FileStorageManager();

const normalizeAssistantTimelineContent = (value: string): string =>
  value.trim().toLowerCase().replace(/\s+/g, ' ');

const resolveProofMimeType = (assetUri: string): string => {
  const extension = assetUri.split('?')[0]?.split('.').pop()?.toLowerCase();
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  if (extension === 'webp') return 'image/webp';
  if (extension === 'gif') return 'image/gif';
  if (extension === 'mp4' || extension === 'm4v') return 'video/mp4';
  if (extension === 'mov') return 'video/quicktime';
  if (extension === 'webm') return 'video/webm';
  if (extension === 'mp3') return 'audio/mpeg';
  if (extension === 'm4a') return 'audio/mp4';
  if (extension === 'wav') return 'audio/wav';
  return 'image/png';
};

export const deliverAssistantTimelineMessage = (
  options: DeliverAssistantTimelineMessageOptions
): SessionTimelineLogEntry | null => {
  const employeeId = options.employeeId?.trim();
  const sessionId = options.sessionId?.trim();
  const content = options.content.trim();
  const source = options.source.trim();
  if (!employeeId || !sessionId || !content || !source) {
    return null;
  }

  const sessionPath = resolveSessionPath(assistantTimelineStorageManager, {
    employeeId,
    sessionId,
    ensureDirectory: true,
  });
  const normalizedContent = normalizeAssistantTimelineContent(content);
  const toolExecutionId = typeof options.metadata?.toolExecutionId === 'string'
    ? options.metadata.toolExecutionId.trim()
    : '';

  try {
    ensureSessionTimeline(sessionPath);
    const recentEntries = readRecentSessionTimelineEntries(sessionPath, { limit: 20 });
    const existingEntry = recentEntries.find(entry => {
      if (entry.role !== 'assistant' || typeof entry.content !== 'string') {
        return false;
      }
      const metadata =
        entry.metadata && typeof entry.metadata === 'object'
          ? (entry.metadata as Record<string, unknown>)
          : {};
      return (
        metadata.source === source &&
        (toolExecutionId
          ? metadata.toolExecutionId === toolExecutionId
          : normalizeAssistantTimelineContent(entry.content) === normalizedContent)
      );
    });
    if (existingEntry) {
      return existingEntry;
    }

    const timestamp = new Date().toISOString();
    const proofMetadata = options.proof
      ? (() => {
          const mimeType =
            options.proof.mimeType?.trim() || resolveProofMimeType(options.proof.assetUri);
          const previewSessionAssetUri =
            options.proof.thumbnailAssetUri?.trim() ||
            (mimeType.startsWith('image/') ? options.proof.assetUri : undefined);
          return {
            ...(previewSessionAssetUri ? { proofImageUrl: previewSessionAssetUri } : {}),
            attachments: [
              {
                name: options.proof.caption?.trim() || 'Progress proof',
                mimeType,
                renderAs: mimeType.startsWith('video/')
                  ? 'video'
                  : mimeType.startsWith('audio/')
                    ? 'audio'
                    : 'image',
                sessionAssetUri: options.proof.assetUri,
                ...(previewSessionAssetUri ? { previewSessionAssetUri } : {}),
              },
            ],
          };
        })()
      : {};
    const metadata = {
      messageType: 'message',
      source,
      ...(options.metadata ?? {}),
      ...proofMetadata,
    };

    const entry = appendSessionTimelineEntry(sessionPath, {
      role: 'assistant',
      content,
      timestamp,
      metadata,
    });
    const messageId = `${sessionId}:${employeeId}:message:${entry.sequence}`;
    emitEventToSession(sessionId, {
      type: 'message_added',
      message: {
        id: messageId,
        role: 'assistant',
        content,
        timestamp: entry.timestamp,
        messageType: 'message',
        metadata: {
          ...metadata,
          timelineSequence: entry.sequence,
        },
      },
    });
    return entry;
  } catch (error) {
    console.warn('[AssistantTimelineDelivery] Failed to deliver assistant message:', error);
    return null;
  }
};
