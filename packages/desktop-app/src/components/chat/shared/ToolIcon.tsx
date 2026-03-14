import React from 'react';

import type { ToolPresentationModel } from '../../../stores/toolPresentationStore';
import { ToolPillIcon } from './ToolPillIcon';

type ToolIconProps = {
  presentation?: Pick<ToolPresentationModel, 'glyph' | 'icon'> | null;
  src?: string | null;
  iconClassName?: string;
  fallback?: React.ReactNode;
};

export const ToolIcon: React.FC<ToolIconProps> = ({
  presentation,
  src,
  iconClassName = 'rounded-sm',
  fallback = null,
}) => {
  if (presentation?.glyph) {
    return <>{presentation.glyph}</>;
  }
  const iconSrc = src ?? presentation?.icon ?? null;
  if (!iconSrc && !fallback) {
    return null;
  }
  return <ToolPillIcon src={iconSrc} className={iconClassName} fallback={fallback} />;
};
