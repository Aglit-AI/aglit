import { WorkspaceSelector } from '@/components/aglit/WorkspaceSelector';
import type { AglitWorkspace } from '@/components/aglit/aglitWorkspaceModel';

interface AglitPageHeaderProps {
  title: string;
  description?: string;
  workspaces: readonly AglitWorkspace[];
  selectedWorkspaceId: string;
  onSelectWorkspace: (workspaceId: string) => void;
  onRefreshWorkspaces?: () => Promise<void> | void;
  refreshingWorkspaces?: boolean;
  canShowWorkspaceSelector?: boolean;
  showWorkspaceSelector?: boolean;
  showSingleWorkspaceSelection?: boolean;
  showIcon?: boolean;
  iconSrc?: string;
  whiteIcon?: boolean;
  centerText?: boolean;
  useCursiveTitle?: boolean;
  useManropeTitle?: boolean;
  compactText?: boolean;
  titleStyle?: React.CSSProperties;
  descriptionStyle?: React.CSSProperties;
  titleLeadingContent?: React.ReactNode;
  titleTrailingContent?: React.ReactNode;
  workspaceSelectorClassName?: string;
}

export function AglitPageHeader({
  title,
  description,
  workspaces,
  selectedWorkspaceId,
  onSelectWorkspace,
  onRefreshWorkspaces,
  refreshingWorkspaces = false,
  canShowWorkspaceSelector,
  showWorkspaceSelector = true,
  showSingleWorkspaceSelection = false,
  showIcon = true,
  iconSrc = '/logo-icon.png',
  whiteIcon = false,
  centerText = false,
  useCursiveTitle = false,
  useManropeTitle = false,
  compactText = false,
  titleStyle,
  descriptionStyle,
  titleLeadingContent,
  titleTrailingContent,
  workspaceSelectorClassName,
}: AglitPageHeaderProps) {
  const shouldShowWorkspaceSelector =
    showWorkspaceSelector && (canShowWorkspaceSelector ?? workspaces.length > 1);
  const titleClassName = compactText ? 'text-[20px]' : 'text-[25px]';
  const titleTrackingClassName = useCursiveTitle
    ? ''
    : useManropeTitle
      ? 'tracking-[-0.015em]'
      : 'tracking-[-0.03em]';
  const containerClassName = centerText
    ? 'mb-3'
    : 'mb-3 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between';
  const titleWrapperClassName = centerText
    ? 'flex min-w-0 items-center justify-center gap-2.5'
    : 'flex min-w-0 items-center gap-2.5';
  const textBlockClassName = centerText
    ? 'min-w-0 flex flex-col items-center text-center'
    : 'min-w-0';
  const titleRowClassName = centerText
    ? 'mx-auto flex w-full max-w-[640px] items-center justify-center gap-2 sm:gap-2.5'
    : 'flex items-center gap-2.5';
  const titleFontClassName = useCursiveTitle ? 'chat-title-script' : '';

  return (
    <div className={containerClassName}>
      {shouldShowWorkspaceSelector && centerText ? (
        <div
          className={workspaceSelectorClassName ?? 'mb-3 flex items-center justify-end'}
        >
          <WorkspaceSelector
            workspaces={workspaces}
            selectedId={selectedWorkspaceId}
            onChange={onSelectWorkspace}
            onRefresh={onRefreshWorkspaces}
            refreshing={refreshingWorkspaces}
            showSingleSelection={showSingleWorkspaceSelection}
          />
        </div>
      ) : null}

      <div className={titleWrapperClassName}>
        {showIcon ? (
          whiteIcon ? (
            <span
              aria-hidden="true"
              className="h-5 w-5 shrink-0 bg-sky-400"
              style={{
                WebkitMaskImage: `url(${iconSrc})`,
                maskImage: `url(${iconSrc})`,
                WebkitMaskRepeat: 'no-repeat',
                maskRepeat: 'no-repeat',
                WebkitMaskPosition: 'center',
                maskPosition: 'center',
                WebkitMaskSize: 'contain',
                maskSize: 'contain',
              }}
            />
          ) : (
            <img src={iconSrc} alt="" className="h-5 w-5 shrink-0 object-contain" />
          )
        ) : null}
        <div className={textBlockClassName}>
          <div className={titleRowClassName}>
            {titleLeadingContent ? <div className="shrink-0">{titleLeadingContent}</div> : null}
            <h1
              className={`${titleClassName} ${titleTrackingClassName} ${titleFontClassName} font-semibold leading-tight text-slate-50`}
              style={
                titleStyle ??
                (useManropeTitle
                  ? { fontFamily: '"Sora", "Manrope", "Segoe UI", sans-serif' }
                  : undefined)
              }
            >
              {title}
            </h1>
            {titleTrailingContent ? <div className="shrink-0">{titleTrailingContent}</div> : null}
          </div>
          {description ? (
            <p
              className={`mt-0.5 max-w-2xl ${compactText ? 'text-[11px]' : 'text-[13px]'} text-slate-400 ${centerText ? 'mx-auto' : ''}`}
              style={descriptionStyle}
            >
              {description}
            </p>
          ) : null}
        </div>
      </div>

      {shouldShowWorkspaceSelector && !centerText ? (
        <WorkspaceSelector
          workspaces={workspaces}
          selectedId={selectedWorkspaceId}
          onChange={onSelectWorkspace}
          onRefresh={onRefreshWorkspaces}
          refreshing={refreshingWorkspaces}
          showSingleSelection={showSingleWorkspaceSelection}
        />
      ) : null}
    </div>
  );
}
