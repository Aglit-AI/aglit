import { type ReactNode, memo } from 'react';

import { getToolActionInputSchema, getToolSchema, type LiveStream, type VisualFrame } from '@aglit-ai/types';
import { Camera, MousePointer, Move, Scroll, Type } from 'lucide-react';

import { type ClickOverlay, ToolLiveStreamPreview } from '../live-stream/ToolLiveStreamPreview';
import { isTerminalProofImagePath } from '../live-stream/terminalAssetPath';
import { ToolPillIcon } from '../shared/ToolPillIcon';
import { ScreenshotPreview } from './screenshot-preview';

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

const toNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const toString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined;

const actionIcon = (kind: VisualActionKind): ReactNode => {
  switch (kind) {
    case 'click':
      return <MousePointer size={12} />;
    case 'drag':
      return <Move size={12} />;
    case 'scroll':
      return <Scroll size={12} />;
    case 'type':
      return <Type size={12} />;
    default:
      return <Camera size={12} />;
  }
};

const Detail = ({ label, value }: { label: string; value: ReactNode }) => (
  <span className="flex min-w-0 items-center gap-1.5">
    <span className="text-muted-foreground">{label}</span>
    <code className="max-w-[280px] truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground/80">
      {value}
    </code>
  </span>
);

const buildDetails = (
  kind: VisualActionKind,
  args: Record<string, unknown>
): ReactNode | undefined => {
  const x = toNumber(args.x);
  const y = toNumber(args.y);
  const selector = toString(args.selector);
  const text = toString(args.text) ?? toString(args.value);
  const direction = toString(args.direction);
  const amount = toNumber(args.amount) ?? toNumber(args.distance);
  const startX = toNumber(args.startX) ?? toNumber(args.start_x);
  const startY = toNumber(args.startY) ?? toNumber(args.start_y);
  const endX = toNumber(args.endX) ?? toNumber(args.end_x);
  const endY = toNumber(args.endY) ?? toNumber(args.end_y);

  const details: ReactNode[] = [];
  if (kind === 'click' && x !== undefined && y !== undefined) {
    details.push(<Detail key="coordinates" label="At" value={`(${x}, ${y})`} />);
  }
  if (selector) {
    details.push(<Detail key="selector" label="Target" value={selector} />);
  }
  if (kind === 'type' && text) {
    details.push(<Detail key="text" label="Text" value={text} />);
  }
  if (kind === 'scroll' && direction) {
    details.push(<Detail key="direction" label="Direction" value={direction} />);
  }
  if (kind === 'scroll' && amount !== undefined) {
    details.push(<Detail key="amount" label="Amount" value={`${amount}px`} />);
  }
  if (
    kind === 'drag' &&
    startX !== undefined &&
    startY !== undefined &&
    endX !== undefined &&
    endY !== undefined
  ) {
    details.push(
      <Detail key="drag" label="From / to" value={`(${startX}, ${startY}) → (${endX}, ${endY})`} />
    );
  }

  return details.length ? (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">{details}</div>
  ) : undefined;
};

interface StandardVisualActionPreviewProps {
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
  toolId,
  action,
  args,
  presentation,
  reason,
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

  const displayName = toString(presentation?.displayName);
  const actionLabel = toString(presentation?.actionLabel);
  const appIcon = toString(presentation?.appIcon) ?? streamIcon ?? undefined;
  const title = displayName ?? definition.fallbackTitle;
  const details = buildDetails(definition.kind, args);
  const icon = appIcon ? (
    <ToolPillIcon
      src={appIcon}
      sizeClassName="h-3.5 w-3.5"
      fallback={actionIcon(definition.kind)}
    />
  ) : (
    actionIcon(definition.kind)
  );

  if (frameSrc || fallbackFrame || streamId) {
    return (
      <ToolLiveStreamPreview
        title={title}
        frameSrc={frameSrc}
        fallbackFrame={fallbackFrame}
        overlay={definition.kind === 'click' ? overlay : null}
        streamLabel={streamLabel ?? displayName}
        streamIcon={appIcon}
        actionLabel={actionLabel}
        reason={reason}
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
        footer={details}
      />
    );
  }

  return (
    <ScreenshotPreview
      title={title}
      icon={icon}
      status={
        actionLabel ? (
          <span className="text-[10px] font-normal text-muted-foreground">({actionLabel})</span>
        ) : undefined
      }
      reason={reason}
    >
      {details}
    </ScreenshotPreview>
  );
});
