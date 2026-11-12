import { createToolPresentation } from '@aglit-ai/types';
import { memo, type ReactNode } from 'react';

import { getToolActionInputSchema, getToolSchema, type LiveStream, type VisualFrame } from '@aglit-ai/types';

import { type ClickOverlay, ToolLiveStreamPreview } from '../live-stream/ToolLiveStreamPreview';
import { isTerminalProofImagePath } from '../live-stream/terminalAssetPath';

type VisualActionKind = 'click' | 'drag' | 'frame' | 'scroll' | 'type';

interface VisualActionDefinition {
  kind: VisualActionKind;
  fallbackTitle: string;
}

const VISUAL_ACTIONS: Record<string, Record<string, VisualActionDefinition>> = {
  p1_browser: {
    click: { kind: 'click', fallbackTitle: 'Click element' },
    scroll: { kind: 'scroll', fallbackTitle: 'Scroll page' },
    type_text: { kind: 'type', fallbackTitle: 'Type text' },
    view: { kind: 'frame', fallbackTitle: 'Browser view' },
  },
  p1_desktop: {
    click: { kind: 'click', fallbackTitle: 'Click' },
    drag: { kind: 'drag', fallbackTitle: 'Drag' },
    move_cursor: { kind: 'click', fallbackTitle: 'Move cursor' },
    screenshot: { kind: 'frame', fallbackTitle: 'Screenshot' },
    scroll: { kind: 'scroll', fallbackTitle: 'Scroll' },
    type: { kind: 'type', fallbackTitle: 'Type text' },
    view: { kind: 'frame', fallbackTitle: 'Desktop view' },
  },
};

const resolveVisualAction = (
  toolId: string,
  action: unknown,
  presentation?: Record<string, unknown>
): VisualActionDefinition | undefined => {
  if (typeof action !== 'string' || !action) return undefined;
  // The generated backend schema also supplies the body before a response exists.
  // This generic contract lets any tool select a live preview without UI tool-id branches.
  const indexedSchema = getToolActionInputSchema(toolId, action);
  const branches = getToolSchema(toolId)?.inputSchema?.oneOf;
  const schema = (indexedSchema ?? (Array.isArray(branches) ? branches.find(branch => {
    const selector = branch?.properties?.action;
    return selector?.const === action ||
      (Array.isArray(selector?.enum) && selector.enum.includes(action));
  }) : undefined)) as Record<string, any> | undefined;
  const actionPresentation = schema?.properties?.action?.x_aglit_ai_action_presentation?.[action];
  if (
    presentation?.previewKind === 'live_stream' ||
    actionPresentation?.previewKind === 'live_stream'
  ) {
    return {
      kind: 'frame',
      fallbackTitle: actionPresentation?.displayName ?? 'Tool activity',
    };
  }
  return VISUAL_ACTIONS[toolId]?.[action];
};

export const isStandardVisualAction = (
  toolId: string,
  action: unknown,
  presentation?: Record<string, unknown>
): action is string => Boolean(resolveVisualAction(toolId, action, presentation));

const toString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined;

interface StandardVisualActionPreviewProps {
  fallback?: ReactNode;
  toolId: string;
  action: string;
  args: Record<string, unknown>;
  presentation?: Record<string, unknown>;
  reason?: string;
  frameSrc?: string | null;
  fallbackFrame?: VisualFrame | null;
  overlay?: ClickOverlay | null;
  streamId?: string | null;
  streamSessionId?: string | null;
  streamLabel?: string | null;
  streamIcon?: string | null;
  resolveStreamById?: (streamId: string) => LiveStream | null;
  resolveAssetUrl?: (path: string) => string;
}

export const StandardVisualActionPreview = memo(function StandardVisualActionPreview({
  fallback,
  toolId,
  action,
  presentation,
  frameSrc,
  fallbackFrame,
  overlay,
  streamId,
  streamSessionId,
  streamLabel,
  streamIcon,
  resolveStreamById,
  resolveAssetUrl,
}: StandardVisualActionPreviewProps) {
  const definition = resolveVisualAction(toolId, action, presentation);
  if (!definition) {
    return null;
  }

  const displayName = createToolPresentation({ toolName: toolId, displayName: presentation?.displayName }).displayName;
  const actionLabel = toString(presentation?.actionLabel);
  const appIcon = toString(presentation?.appIcon) ?? streamIcon ?? undefined;
  const title = displayName ?? definition.fallbackTitle;
  if (frameSrc || fallbackFrame || streamId) {
    return (
      <ToolLiveStreamPreview
        title={title}
        frameSrc={frameSrc}
        fallbackFrame={fallbackFrame}
        emptyFallback={fallback}
        overlay={definition.kind === 'click' ? overlay : null}
        streamLabel={streamLabel ?? displayName}
        streamIcon={appIcon}
        actionLabel={actionLabel}
        streamId={streamId}
        streamSessionId={streamSessionId}
        resolveStreamById={resolveStreamById}
        resolveAssetUrl={resolveAssetUrl}
        preferLiveStreamFrames
        proofImagePath={
          fallbackFrame && 'path' in fallbackFrame && isTerminalProofImagePath(fallbackFrame.path)
            ? fallbackFrame.path
            : undefined
        }
      />
    );
  }

  return fallback ?? null;
});
