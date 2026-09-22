import { memo } from 'react';

import { ToolPreviewHeader } from '../tools/components/ToolPreviewHeader';

interface StandardToolPreviewProps {
  fallbackTitle: string;
  summary: string;
  isError?: boolean;
}

/**
 * Canonical preview for tools that do not need an artifact-specific body.
 *
 * ToolPreviewHeader reads the audited presentation model from context, so this
 * component never branches on tool ids or reconstructs labels from arguments.
 */
export const StandardToolPreview = memo(
  ({ fallbackTitle, summary, isError = false }: StandardToolPreviewProps) => (
    <div className="space-y-1 py-1" data-standard-tool-preview>
      <ToolPreviewHeader title={fallbackTitle} tone={isError ? 'error' : 'default'} />
      <p
        className={`whitespace-pre-wrap break-words text-[10px] leading-relaxed ${
          isError ? 'text-rose-600' : 'text-muted-foreground'
        }`}
      >
        {summary}
      </p>
    </div>
  )
);
StandardToolPreview.displayName = 'StandardToolPreview';
