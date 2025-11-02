import type { AgentExamplePhrase } from '@aglit-ai/types';
import { Sparkles } from 'lucide-react';

import type { ActionConfig } from '../components/layouts/types';

interface BuildActionOptions {
  id?: string;
  label?: string;
  disabled?: boolean;
  loading?: boolean;
  onClick: () => void;
  onPhraseClick?: (phrase: AgentExamplePhrase) => void;
  examplePhrases?: AgentExamplePhrase[];
}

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
  onPhraseClick,
  examplePhrases,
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
    onPhraseClick,
    examplePhrases,
  };
}
