import type { LiveStream, SessionPausedAction } from '@aglit-ai/types';
import { deriveStreamTitle } from '@aglit-ai/types';
import { deriveStreamTargetHints, getStreamTitle } from '../../../stores/liveStreamStore';
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { normalizeToolIdentifier } from '../toolIdentifiers';
import {
  computeClickOverlay,
  deriveOverlayFromAnnotations,
  resolveToolPreviewFrame,
} from '../utils/toolPreview';

/** What a pending approval will act on: the screen it targets and, for clicks, where. */
export type ApprovalPreview = {
  frameSrc: string | null;
  overlay: { xPercent: number; yPercent: number } | null;
  streamLabel: string | null;
  streamIcon: string | null;
  streamId: string | null;
  streamSessionId: string | null;
  terminalSessionId: string | null;
};

export const toIdentifierString = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
};

export const toRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

export const normalizeApprovalPreviewArgs = (
  args: Record<string, unknown>,
  normalizedToolId: string
): Record<string, unknown> => {
  if (!normalizedToolId.startsWith('custom_')) {
    return args;
  }
  const nestedPayload = toRecord(args.payload);
  if (!nestedPayload) {
    return args;
  }
  return {
    ...args,
    ...nestedPayload,
  };
};

export const isClickToolIdentifier = (id: string): boolean =>
  id.includes('_click') || id.endsWith('click') || id.includes('pointer');

/**
 * The preview for a pending approval, shared by the chat window and Notifications
 * so both show the same frame and click target.
 */
export function resolveApprovalPreview(approvalSource: SessionPausedAction, {
  sessionIdForStreams, liveStreams, getStreamFromStore, resolveFrame = path => resolveSessionAssetSrc([path]) ?? path,
}: {
  sessionIdForStreams: string | null | undefined;
  liveStreams: LiveStream[];
  getStreamFromStore?: (sessionId: string, streamId: string) => LiveStream | null | undefined;
  resolveFrame?: (path: string) => string;
}): ApprovalPreview | null {
    const args =
      approvalSource.tool?.arguments && typeof approvalSource.tool.arguments === 'object'
        ? (approvalSource.tool.arguments as Record<string, unknown>)
        : {};
    const normalizedToolId = normalizeToolIdentifier(
      approvalSource.tool?.presentation?.resolvedToolId ?? approvalSource.tool?.name
    );
    if (!normalizedToolId) {
      return null;
    }
    const previewArgs = normalizeApprovalPreviewArgs(args, normalizedToolId);
    const toolMeta =
      approvalSource.tool && typeof approvalSource.tool === 'object'
        ? ((approvalSource.tool as Record<string, unknown>).metadata as
            | Record<string, unknown>
            | undefined)
        : undefined;
    const targetSessionId = approvalSource.sessionId ?? sessionIdForStreams;
    const hints = deriveStreamTargetHints(previewArgs, [toolMeta]);
    const pausedStreamId = toIdentifierString(approvalSource.streamId);
    const streamIdFromArgs =
      typeof (previewArgs.streamId ?? previewArgs.streamID) === 'string'
        ? ((previewArgs.streamId ?? previewArgs.streamID) as string)
        : undefined;
    const explicitStreamId = pausedStreamId || streamIdFromArgs || hints.streamId || null;
    const previewResolution = resolveToolPreviewFrame({
      normalizedToolId,
      args: previewArgs,
      metadata: toolMeta,
      executionId: approvalSource.id,
      streams: liveStreams,
      resolveStreamById: explicitStreamId
        ? streamId =>
            (targetSessionId ? getStreamFromStore?.(targetSessionId, streamId) : null) ??
            liveStreams.find(entry => entry.streamId === streamId) ??
            null
        : undefined,
    });
    const stream = previewResolution.stream;
    const frame = previewResolution.frame;
    const trimLabel = (value: unknown): string | null => {
      if (typeof value !== 'string') {
        return null;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    };
    const isBrowserTabPreview = Boolean(
      normalizedToolId.startsWith('p1_browser') &&
      (stream?.tabId ||
        stream?.tabName ||
        toolMeta?.tabId ||
        toolMeta?.targetTabId ||
        toolMeta?.tabName)
    );
    const websiteLabel = trimLabel(toolMeta?.displayName) ?? trimLabel(toolMeta?.website);
    const tabTitle =
      trimLabel(stream?.tabName) ??
      trimLabel(toolMeta?.tabName) ??
      trimLabel(stream?.windowName) ??
      trimLabel(approvalSource.windowName);
    const fallbackStreamLabel =
      approvalSource.appName || approvalSource.windowName
        ? deriveStreamTitle(approvalSource.appName ?? '', approvalSource.windowName ?? '')
        : null;
    const streamLabel =
      stream && frame
        ? isBrowserTabPreview
          ? (() => {
              const primary =
                websiteLabel && websiteLabel.toLowerCase() !== 'browser'
                  ? websiteLabel
                  : (trimLabel(stream.appName) ?? 'Browser');
              if (tabTitle && tabTitle.toLowerCase() !== primary.toLowerCase()) {
                return `${primary}\n${tabTitle}`;
              }
              return primary;
            })()
          : getStreamTitle(stream)
        : frame
          ? (previewResolution.metadataLabel ?? fallbackStreamLabel)
          : null;
    const streamIcon = previewResolution.streamIcon ?? approvalSource.appIcon ?? null;
    const resolvedStreamId = previewResolution.streamId ?? explicitStreamId ?? null;
    const resolvedStreamSessionId = targetSessionId ?? stream?.sessionId ?? null;
    const resolvedTerminalSessionId = normalizedToolId.startsWith('p1_terminal')
      ? (toIdentifierString(toolMeta?.terminalSessionId) ??
        toIdentifierString(toolMeta?.windowId) ??
        toIdentifierString(previewArgs.windowId) ??
        null)
      : null;
    if (!frame) {
      return {
        frameSrc: null,
        overlay: null,
        streamLabel,
        streamIcon,
        streamId: resolvedStreamId,
        streamSessionId: resolvedStreamSessionId,
        terminalSessionId: resolvedTerminalSessionId,
      };
    }
    const frameSrc = resolveFrame(frame.path);
    const overlay =
      stream && isClickToolIdentifier(normalizedToolId)
        ? (computeClickOverlay(previewArgs, frame) ?? deriveOverlayFromAnnotations(stream, frame))
        : null;
    return {
      frameSrc,
      overlay,
      streamLabel,
      streamIcon,
      streamId: resolvedStreamId,
      streamSessionId: resolvedStreamSessionId,
      terminalSessionId: resolvedTerminalSessionId,
    };
}
