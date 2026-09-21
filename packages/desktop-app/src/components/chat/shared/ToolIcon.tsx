import React, { memo } from 'react';

import type { ToolPresentation } from '@aglit-ai/types';
import { Wrench } from 'lucide-react';

import type { ToolPresentationModel } from '../../../stores/toolPresentationStore';
import { resolveCoreToolPillGlyph } from './ToolPillGlyph';
import { ToolPillIcon } from './ToolPillIcon';

type ToolIconProps = {
  presentation?:
    | (Pick<ToolPresentationModel, 'glyph' | 'icon'> &
        Partial<Pick<ToolPresentationModel, 'rawToolName'>>)
    | null;
  toolPresentation?: Pick<ToolPresentation, 'resolvedToolId' | 'appIcon'> | null;
  src?: string | null;
  iconClassName?: string;
  glyphClassName?: string;
  fallback?: React.ReactNode;
};

export const ToolIcon = memo(function ToolIcon({
  presentation,
  toolPresentation,
  src,
  iconClassName = 'rounded-sm',
  glyphClassName = 'h-3.5 w-3.5 shrink-0 text-white',
  fallback = null,
}: ToolIconProps) {
  if (presentation?.glyph) {
    return <>{presentation.glyph}</>;
  }

  const semanticGlyph = resolveCoreToolPillGlyph(
    presentation?.rawToolName ?? toolPresentation?.resolvedToolId,
    glyphClassName
  );
  if (semanticGlyph) {
    return <>{semanticGlyph}</>;
  }

  const fallbackIcon = fallback ?? (
    <Wrench className="h-3.5 w-3.5 shrink-0 text-slate-600" aria-hidden="true" />
  );
  const iconSrc = src ?? presentation?.icon ?? toolPresentation?.appIcon ?? null;
  if (!iconSrc) {
    return <>{fallbackIcon}</>;
  }
  return <ToolPillIcon src={iconSrc} className={iconClassName} fallback={fallbackIcon} />;
});
