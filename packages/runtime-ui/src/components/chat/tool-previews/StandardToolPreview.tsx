import { memo } from 'react';

import { ToolPreviewHeader, useIsToolPreviewBody } from '../tools/components/ToolPreviewHeader';
import { useToolPreviewPresentation } from '../shared/ToolPreviewPresentation';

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
  ({ fallbackTitle, summary, isError = false }: StandardToolPreviewProps) => {
    const presentation = useToolPreviewPresentation();
    const isArtifactBody = useIsToolPreviewBody();
    const repeatedReason = summary.trim().toLocaleLowerCase() ===
      (presentation?.reason || fallbackTitle).trim().toLocaleLowerCase();
    // A repeated activity label is not an artifact. Status already belongs to
    // the shared tool shell; do not present an empty success card as evidence.
    const statusOnly = /^(completed|done|success)$/i.test(summary.trim());
    if ((repeatedReason || statusOnly) && !isError) return null;
    return (
      <div className="min-w-0 overflow-hidden rounded-lg border border-neutral-200 bg-white text-neutral-950" data-standard-tool-preview>
        {!isArtifactBody && (
          <div className="min-w-0 border-b border-neutral-100 px-2.5 py-1.5">
            <ToolPreviewHeader
              title={fallbackTitle}
              tone={isError ? 'error' : 'default'}
              hideReason
            />
          </div>
        )}
        <div className={`max-h-36 overflow-y-auto whitespace-pre-wrap break-words px-2.5 py-2 text-[10px] leading-[14px] ${isError ? 'text-rose-700' : 'text-neutral-600'}`}>
          {repeatedReason ? 'Failed' : summary}
        </div>
      </div>
    );
  }
);
StandardToolPreview.displayName = 'StandardToolPreview';
