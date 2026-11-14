import { createToolPresentation } from '@aglit-ai/types';
import { memo, type ReactNode } from 'react';

import { getToolActionInputSchema, getToolSchema, type LiveStream, type VisualFrame } from '@aglit-ai/types';

import { type ClickOverlay, ToolLiveStreamPreview } from '../live-stream/ToolLiveStreamPreview';
import { ExpandableSecureImage } from '../../shared/ExpandableSecureMedia';
import { isTerminalProofImagePath } from '../live-stream/terminalAssetPath';
import { TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_PX, useIsTimelineToolPreview } from './TimelineToolPreviewContext';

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

function BrowserActionScreenshot({ src, title, marker }: {
  src: string;
  title: string;
  marker?: Record<string, unknown>;
}) {
  const maxHeight = useIsTimelineToolPreview() ? TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_PX : 220;
  const viewport = marker?.viewport as Record<string, unknown> | undefined;
  const width = viewport?.width;
  const height = viewport?.height;
  const aspect = typeof width === 'number' && typeof height === 'number' &&
    Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    ? width / height : undefined;
  const coordinate = (value: unknown) => typeof value === 'number' && Number.isFinite(value)
    ? Math.min(100, Math.max(0, value * 100)) : 0;
  const x = coordinate(marker?.x);
  const y = coordinate(marker?.y);
  const endX = marker?.kind === 'scroll'
    ? coordinate(x / 100 + (typeof marker.dx === 'number' ? marker.dx * 0.12 : 0))
    : coordinate(marker?.endX);
  const endY = marker?.kind === 'scroll'
    ? coordinate(y / 100 + (typeof marker.dy === 'number' ? marker.dy * 0.12 : 0))
    : coordinate(marker?.endY);
  const angle = Math.atan2(endY - y, endX - x);
  const arrow = [angle + Math.PI * 0.82, angle - Math.PI * 0.82]
    .map(direction => `${endX + 2.5 * Math.cos(direction)},${endY + 2.5 * Math.sin(direction)}`);
  const trail = marker?.kind === 'drag' || marker?.kind === 'scroll';
  return (
    <div className="flex justify-center overflow-hidden rounded-md bg-muted/40">
      <div className="relative min-w-0 overflow-hidden [&>button]:h-full [&>button]:w-full"
        style={aspect ? { width: `min(100%, ${maxHeight * aspect}px)`, aspectRatio: aspect } : { width: '100%', height: maxHeight }}>
        <ExpandableSecureImage src={src} alt={title} dialogTitle={title}
          className="h-full w-full object-contain" draggable={false} loading="lazy" />
        {aspect && marker && (
          <svg className="pointer-events-none absolute inset-0 h-full w-full"
            aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
            {marker.kind === 'type' ? (
              <rect x={x} y={y} width={coordinate(marker.width)} height={coordinate(marker.height)}
                fill="#38bdf833" stroke="#38bdf8" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            ) : trail ? (
              <g fill="none" strokeLinecap="round" strokeLinejoin="round">
                {[{ stroke: '#0f172a', width: 5 }, { stroke: '#fbbf24', width: 2.5 }].map(({ stroke, width }) => (
                  <g key={stroke} stroke={stroke}>
                    <line x1={x} y1={y} x2={endX} y2={endY} strokeWidth={width} vectorEffect="non-scaling-stroke" />
                    <polyline points={`${arrow[0]} ${endX},${endY} ${arrow[1]}`}
                      strokeWidth={width} vectorEffect="non-scaling-stroke" />
                  </g>
                ))}
              </g>
            ) : null}
          </svg>
        )}
        {aspect && marker && marker.kind !== 'type' && (
          <span aria-hidden="true"
            className="pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-amber-400 bg-amber-400/30 shadow-[0_0_0_1px_#0f172a]"
            style={{ left: `${x}%`, top: `${y}%` }} />
        )}
      </div>
    </div>
  );
}

interface StandardVisualActionPreviewProps {
  fallback?: ReactNode;
  toolId: string;
  action: string;
  args: Record<string, unknown>;
  presentation?: Record<string, unknown>;
  reason?: string;
  frameSrc?: string | null;
  browserActionEvidence?: { src: string; marker?: Record<string, unknown> };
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
  browserActionEvidence,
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
  if (browserActionEvidence) {
    return <BrowserActionScreenshot src={browserActionEvidence.src}
      title={actionLabel ?? definition.fallbackTitle} marker={browserActionEvidence.marker} />;
  }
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
