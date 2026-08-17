import { type ReactNode, createContext, memo, useContext } from 'react';

export type ToolPreviewHeaderTone = 'default' | 'success' | 'error' | 'warning' | 'info';

interface ToolPreviewHeaderProps {
  icon?: ReactNode;
  title: string;
  tone?: ToolPreviewHeaderTone;
  status?: ReactNode;
  action?: ReactNode;
}

const ToolPreviewHeaderActionContext = createContext<ReactNode>(null);

export const ToolPreviewHeaderActionProvider = ToolPreviewHeaderActionContext.Provider;

const TOOL_PREVIEW_HEADER_TONES: Record<ToolPreviewHeaderTone, string> = {
  default: 'text-neutral-950',
  success: 'text-neutral-950',
  error: 'text-neutral-950',
  warning: 'text-neutral-950',
  info: 'text-neutral-950',
};

export const ToolPreviewHeader = memo(
  ({ icon, title, tone = 'default', status, action }: ToolPreviewHeaderProps) => {
    const contextualAction = useContext(ToolPreviewHeaderActionContext);
    const resolvedAction = action ?? contextualAction;

    return (
      <div
        className={`flex min-w-0 max-w-full items-center gap-1.5 ${TOOL_PREVIEW_HEADER_TONES[tone]}`}
        style={{
          paddingInlineStart: 'env(safe-area-inset-left, 0px)',
          paddingInlineEnd: 'env(safe-area-inset-right, 0px)',
        }}
        data-tool-preview-header
      >
        {icon ? (
          <span
            className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center bg-transparent text-current [&>img]:h-3.5 [&>img]:w-3.5 [&>img]:object-contain [&>svg]:h-3 [&>svg]:w-3 [&>svg]:!text-neutral-950"
            data-tool-preview-header-icon
          >
            {icon}
          </span>
        ) : null}
        <span
          className="min-w-0 truncate text-[11px] font-medium leading-tight"
          title={title}
          data-tool-preview-header-title
        >
          {title}
        </span>
        {status ? (
          <span className="inline-flex shrink-0 items-center" data-tool-preview-header-status>
            {status}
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
    );
  }
);
ToolPreviewHeader.displayName = 'ToolPreviewHeader';
