import React, { memo } from 'react';

import type { ToolPresentation } from '@aglit-ai/types';
import { Wrench } from 'lucide-react';

import type { ToolPresentationModel } from '../../../stores/toolPresentationStore';
import { normalizeToolIdentifier } from '../toolIdentifiers';
import { resolveCoreToolPillGlyph } from './ToolPillGlyph';
import { ToolPillIcon } from './ToolPillIcon';

type ToolIconProps = {
  presentation?:
    | (Pick<ToolPresentationModel, 'glyph' | 'icon'> &
        Partial<Pick<ToolPresentationModel, 'rawToolName' | 'execution'>>)
    | null;
  toolPresentation?: Pick<ToolPresentation, 'resolvedToolId' | 'appIcon'> | null;
  src?: string | null;
  iconClassName?: string;
  glyphClassName?: string;
  fallback?: React.ReactNode;
  tone?: 'default' | 'dark';
};

const applyTone = (node: React.ReactNode, _tone: ToolIconProps['tone']): React.ReactNode => {
  if (!React.isValidElement(node)) {
    return node;
  }
  const existingStyle = (node.props as { style?: React.CSSProperties }).style;
  return React.cloneElement(node as React.ReactElement<{ style?: React.CSSProperties }>, {
    style: { ...existingStyle, color: 'var(--aglit-tool-glyph-color, var(--aglit-color-text))' },
  });
};

export const ToolIcon = memo(function ToolIcon({
  presentation,
  toolPresentation,
  src,
  iconClassName = 'rounded-sm',
  glyphClassName = 'aglit-tool-glyph h-3.5 w-3.5 shrink-0',
  fallback = null,
  tone = 'default',
}: ToolIconProps) {
  if (presentation?.glyph) {
    return <>{applyTone(presentation.glyph, tone)}</>;
  }

  const toolId = presentation?.rawToolName ?? toolPresentation?.resolvedToolId;
  const normalizedToolId = normalizeToolIdentifier(toolId);
  const action = presentation?.execution?.arguments?.action;
  const normalizedAction = typeof action === 'string' ? action.trim().toLowerCase() : null;
  if (
    normalizedToolId === 'p1_pipeline' || normalizedToolId.startsWith('p1_pipeline_') ||
    normalizedToolId === 'p1_task' || normalizedToolId.startsWith('p1_task_') ||
    normalizedToolId === 'p1_goal' || normalizedToolId.startsWith('p1_goal_') ||
    ['create_goal', 'get_goal', 'update_goal'].includes(normalizedToolId) ||
    normalizedToolId === 'p1_wait' ||
    normalizedToolId === 'p1_system_wait' ||
    (normalizedToolId === 'p1_system' && normalizedAction === 'wait')
  ) {
    return (
      <>{applyTone(resolveCoreToolPillGlyph(toolId, glyphClassName, normalizedAction), tone)}</>
    );
  }
  const semanticGlyph = resolveCoreToolPillGlyph(toolId, glyphClassName, normalizedAction);
  const fallbackIcon = fallback ?? applyTone(semanticGlyph, tone) ?? (
    <Wrench className="aglit-tool-glyph h-3.5 w-3.5 shrink-0" aria-hidden="true" />
  );
  const iconSrc = src ?? presentation?.icon ?? toolPresentation?.appIcon ?? null;
  if (iconSrc) {
    return <ToolPillIcon src={iconSrc} className={iconClassName} fallback={fallbackIcon} />;
  }

  if (semanticGlyph) {
    return <>{applyTone(semanticGlyph, tone)}</>;
  }

  return <>{applyTone(fallbackIcon, tone)}</>;
});
