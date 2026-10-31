import { Sparkles } from 'lucide-react';

import type { ActionConfig } from '../components/layouts/types';

interface BuildActionOptions {
  id?: string;
  label?: string;
  disabled?: boolean;
  loading?: boolean;
  onClick: () => void;
  /** Tooltip shown when button is disabled */
  disabledTooltip?: string;
}

/** Default tooltip for system default profiles */
export const SYSTEM_DEFAULT_TOOLTIP = "Can't edit system defaults";

/**
 * Helper to create a consistently styled "Build" action button
 * for detail headers across the application.
 */
export function createBuildAction({
  id = 'enhance',
  label = 'Build',
  disabled = false,
  loading = false,
  onClick,
  disabledTooltip = SYSTEM_DEFAULT_TOOLTIP,
}: BuildActionOptions): ActionConfig {
  return {
    id,
    label,
    variant: 'secondary',
    size: 'md',
    icon: <Sparkles size={16} />,
    disabled,
    loading,
    onClick,
    tooltip: disabled ? disabledTooltip : undefined,
  };
}
