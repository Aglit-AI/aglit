import { AglitSelector } from '@/components/aglit/AglitSelector';
import type { AglitWorkspace } from '@/utils/aglitWorkspace';

interface AglitPageHeaderProps {
  title: string;
  description?: string;
  workspaces: readonly AglitWorkspace[];
  selectedWorkspaceId: string;
  onSelectWorkspace: (workspaceId: string) => void;
  iconSrc?: string;
  whiteIcon?: boolean;
  centerText?: boolean;
  useCursiveTitle?: boolean;
  useManropeTitle?: boolean;
  compactText?: boolean;
}

export function AglitPageHeader({
  title,
  description,
  workspaces,
  selectedWorkspaceId,
  onSelectWorkspace,
  iconSrc = '/logo-icon.png',
  whiteIcon = false,
  centerText = false,
  useCursiveTitle = false,
  useManropeTitle = false,
  compactText = false,
}: AglitPageHeaderProps) {
  const titleClassName = compactText ? 'text-[22px]' : 'text-[29px]';
  const titleTrackingClassName = useManropeTitle ? 'tracking-[-0.015em]' : 'tracking-[-0.03em]';
  const containerClassName = centerText
    ? 'relative mb-5 flex flex-col items-center gap-3'
    : 'mb-5 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between';

  return (
    <div className={containerClassName}>
      <div className={`flex min-w-0 items-center gap-3 ${centerText ? 'justify-center' : ''}`}>
        {whiteIcon ? (
          <span
            aria-hidden="true"
            className="h-6 w-6 shrink-0 bg-sky-400"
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
          <img src={iconSrc} alt="" className="h-6 w-6 shrink-0 object-contain" />
        )}
        <div className={`min-w-0 ${centerText ? 'flex flex-col items-center text-center' : ''}`}>
          <h1
            className={`${titleClassName} ${titleTrackingClassName} font-semibold leading-tight text-slate-50`}
            style={
              useManropeTitle
                ? { fontFamily: '"Sora", "Manrope", "Segoe UI", sans-serif' }
                : useCursiveTitle
                  ? { fontFamily: '"Snell Roundhand", "Brush Script MT", "Segoe Script", cursive' }
                  : undefined
            }
          >
            {title}
          </h1>
          {description ? (
            <p
              className={`mt-1 max-w-2xl ${compactText ? 'text-xs' : 'text-sm'} text-slate-400 ${centerText ? 'mx-auto' : ''}`}
            >
              {description}
            </p>
          ) : null}
        </div>
      </div>

      <div className={centerText ? 'w-full sm:absolute sm:right-0 sm:top-0 sm:w-auto' : ''}>
        <AglitSelector
          workspaces={workspaces}
          selectedId={selectedWorkspaceId}
          onChange={onSelectWorkspace}
        />
      </div>
    </div>
  );
}
