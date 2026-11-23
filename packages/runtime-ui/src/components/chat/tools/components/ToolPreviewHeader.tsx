import '../../tool-previews/tool-preview-appearance.css';

import { type ReactNode, createContext, memo, useContext } from 'react';

import { ToolIcon } from '../../shared/ToolIcon';
import { useToolPreviewPresentation } from '../../shared/ToolPreviewPresentation';

export type ToolPreviewHeaderTone = 'default' | 'success' | 'error' | 'warning' | 'info';

interface ToolPreviewHeaderProps {
  icon?: ReactNode;
  title: string;
  tone?: ToolPreviewHeaderTone;
  status?: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
  reason?: ReactNode;
  hideReason?: boolean;
}

const ToolPreviewHeaderActionContext = createContext<ReactNode>(null);
const ToolPreviewBodyContext = createContext(false);

/** Artifact renderers retain their details/actions; the shared shell owns identity. */
export const ToolPreviewBodyProvider = ToolPreviewBodyContext.Provider;
export const useIsToolPreviewBody = (): boolean => useContext(ToolPreviewBodyContext);

export const ToolPreviewHeaderActionProvider = ToolPreviewHeaderActionContext.Provider;

const TOOL_PREVIEW_HEADER_TONES: Record<ToolPreviewHeaderTone, string> = {
  default: 'tool-preview-text',
  success: 'tool-preview-text',
  error: 'tool-preview-text',
  warning: 'tool-preview-text',
  info: 'tool-preview-text',
};

const normalizedText = (value: ReactNode): string =>
  typeof value === 'string' ? value.trim().toLocaleLowerCase() : '';

export const ToolPreviewHeader = memo(
  ({
    icon,
    title,
    tone = 'default',
    status,
    detail,
    action,
    reason,
    hideReason = true,
  }: ToolPreviewHeaderProps) => {
    const contextualAction = useContext(ToolPreviewHeaderActionContext);
    const isArtifactBody = useContext(ToolPreviewBodyContext);
    const presentation = useToolPreviewPresentation();
    const resolvedAction = action ?? contextualAction;
    const resolvedIcon = presentation ? (
      <ToolIcon presentation={presentation} fallback={icon} />
    ) : (
      icon
    );
    const resolvedTitle = presentation ? presentation.actionTitle : title;
    const displayName = presentation ? [presentation.displayName, presentation.operationLabel].filter(Boolean).join(' · ') : null;
    const resolvedStatus = status;
    const resolvedSubtitle = displayName && normalizedText(displayName) !== normalizedText(resolvedTitle)
      ? displayName : null;
    const candidateReason = presentation?.reason?.trim() || reason;
    const reasonText = normalizedText(candidateReason);
    const resolvedReason =
      !hideReason &&
      reasonText &&
      reasonText !== normalizedText(resolvedTitle) &&
      reasonText !== normalizedText(displayName)
        ? candidateReason
        : null;

    if (isArtifactBody) {
      // The shell owns identity and intent. Artifact bodies own the image,
      // command, diff or structured data, without a second action heading.
      if (!detail && !status && !resolvedAction) return null;
      return (
        <div
          className="flex min-w-0 flex-wrap items-center gap-1.5 text-[10px] leading-[14px] tool-preview-secondary"
          data-tool-preview-artifact-details
        >
          {detail}
          <span>{status}</span>
          {resolvedAction && <span className="ml-auto shrink-0">{resolvedAction}</span>}
        </div>
      );
    }

    return (
      <div
        className={`min-w-0 max-w-full ${TOOL_PREVIEW_HEADER_TONES[tone]}`}
        style={{
          paddingInlineStart: 'env(safe-area-inset-left, 0px)',
          paddingInlineEnd: 'env(safe-area-inset-right, 0px)',
        }}
        data-tool-preview-header
      >
        <div className="flex min-w-0 max-w-full items-center gap-1.5">
          {resolvedIcon ? (
            <span
              className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center bg-transparent text-current [&>img]:h-3.5 [&>img]:w-3.5 [&>img]:object-contain [&>svg]:h-3 [&>svg]:w-3 [&>svg]:text-current"
              data-tool-preview-header-icon
            >
              {resolvedIcon}
            </span>
          ) : null}
          <span
            className="min-w-0 truncate text-[11px] font-medium leading-tight"
            title={resolvedTitle}
            data-tool-preview-header-title
          >
            {resolvedTitle}
          </span>
          {resolvedStatus ? (
            <span className="inline-flex shrink-0 items-center" data-tool-preview-header-status>
              {resolvedStatus}
            </span>
          ) : null}
          {detail ? (
            <span
              className="min-w-0 flex-1 truncate text-[10px] font-normal tool-preview-secondary"
              title={typeof detail === 'string' ? detail : undefined}
              data-tool-preview-header-detail
            >
              {detail}
            </span>
          ) : null}
          {resolvedAction ? (
            <span
              className="ml-auto inline-flex shrink-0 items-center"
              data-tool-preview-header-action
            >
              {resolvedAction}
            </span>
          ) : null}
        </div>
        {resolvedSubtitle ? (
          <div className="mt-0.5 truncate text-[10px] tool-preview-secondary" data-tool-preview-header-subtitle>
            {resolvedSubtitle}
          </div>
        ) : null}
        {resolvedReason ? (
          <div
            className="mt-0.5 truncate text-[10px] italic tool-preview-secondary"
            data-tool-preview-header-reason
          >
            {resolvedReason}
          </div>
        ) : null}
      </div>
    );
  }
);
ToolPreviewHeader.displayName = 'ToolPreviewHeader';
