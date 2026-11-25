import { memo } from 'react';

import { ToolPreviewHeader, useIsToolPreviewBody } from '../tools/components/ToolPreviewHeader';
import { useToolPreviewPresentation } from '../shared/ToolPreviewPresentation';

interface StandardToolPreviewProps {
  fallbackTitle: string;
  summary: string;
  isError?: boolean;
}

const RUNTIME_STOP_NOTICE =
  /^(?:The pending tool request was cancelled by the runtime\. This is not a user rejection\.\s*)?(?:Session stopped before pending tool approvals were resolved\.|Tool execution cancelled due to session stop\.?)?$/;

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
    // Stopping a chat cancels whatever was waiting. The employee gets the runtime wording;
    // a person reads one plain line, and it is not an error they have to fix.
    const stoppedWithChat = Boolean(summary.trim()) && RUNTIME_STOP_NOTICE.test(summary.trim());
    return (
      <div className="min-w-0 overflow-hidden rounded-lg border tool-preview-border tool-preview-surface tool-preview-text" data-standard-tool-preview>
        {!isArtifactBody && (
          <div className="min-w-0 border-b tool-preview-border px-2.5 py-1.5">
            <ToolPreviewHeader
              title={fallbackTitle}
              tone={isError && !stoppedWithChat ? 'error' : 'default'}
              hideReason
            />
          </div>
        )}
        <div className={`max-h-36 overflow-y-auto whitespace-pre-wrap break-words px-2.5 py-2 text-[10px] leading-[14px] ${isError && !stoppedWithChat ? 'tool-preview-text-danger' : 'tool-preview-secondary'}`}>
          {stoppedWithChat ? 'Stopped when the chat was stopped.' : repeatedReason ? 'Failed' : summary}
        </div>
      </div>
    );
  }
);
StandardToolPreview.displayName = 'StandardToolPreview';
