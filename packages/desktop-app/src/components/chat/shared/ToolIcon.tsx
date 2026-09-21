import React, { memo } from 'react';

import { Wrench } from 'lucide-react';

import type { ToolPresentationModel } from '../../../stores/toolPresentationStore';
import { resolveCoreToolPillGlyph } from './ToolPillGlyph';
import { ToolPillIcon } from './ToolPillIcon';

type ToolIconProps = {
  presentation?: (Pick<ToolPresentationModel, 'glyph' | 'icon'> &
    Partial<Pick<ToolPresentationModel, 'rawToolName'>>) | null;
  src?: string | null;
  iconClassName?: string;
  fallback?: React.ReactNode;
};

export const ToolIcon = memo(function ToolIcon({
  presentation,
  src,
  iconClassName = 'rounded-sm',
  fallback = null,
}: ToolIconProps) {
  if (presentation?.glyph) {
    return <>{presentation.glyph}</>;
  }

  const semanticGlyph = resolveCoreToolPillGlyph(presentation?.rawToolName);
  if (semanticGlyph) {
    return <>{semanticGlyph}</>;
  }

  const fallbackIcon = fallback ?? (
    <Wrench className="h-3.5 w-3.5 shrink-0 text-slate-600" aria-hidden="true" />
  );
  const iconSrc = src ?? presentation?.icon ?? null;
  if (!iconSrc) {
    return <>{fallbackIcon}</>;
  }
  return <ToolPillIcon src={iconSrc} className={iconClassName} fallback={fallbackIcon} />;
});
