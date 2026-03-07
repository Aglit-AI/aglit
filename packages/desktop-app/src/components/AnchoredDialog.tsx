import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { X } from 'lucide-react';

interface AnchoredDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  widthClassName?: string;
  className?: string;
  bodyClassName?: string;
  headerClassName?: string;
  footerClassName?: string;
  compact?: boolean;
  hideHeader?: boolean;
  uniformSurface?: boolean;
  children?: React.ReactNode;
  footer?: React.ReactNode;
}

export const AnchoredDialog = memo(function AnchoredDialog({
  isOpen,
  onClose,
  title,
  description,
  widthClassName = 'w-[320px]',
  className,
  bodyClassName,
  headerClassName,
  footerClassName,
  compact = false,
  hideHeader = false,
  uniformSurface = false,
  children,
  footer,
}: AnchoredDialogProps) {
  const { t } = useTypedTranslation();

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className={`${widthClassName} overflow-hidden ${compact ? 'rounded-[22px]' : 'rounded-[28px]'} border border-slate-700/85 bg-slate-950/98 shadow-[0_28px_84px_-38px_rgba(0,0,0,0.82)] backdrop-blur-xl ${className ?? ''}`.trim()}
    >
      {!hideHeader ? (
        <div
          className={`relative ${uniformSurface ? '' : 'border-b border-slate-800/85 bg-slate-950/45'} ${compact ? 'px-3 py-3' : 'px-4 py-4'} ${headerClassName ?? ''}`.trim()}
        >
          <button
            type="button"
            className={`absolute inline-flex items-center justify-center rounded-full border border-slate-700/80 bg-slate-900/85 text-slate-300 transition hover:border-slate-500 hover:text-white ${compact ? 'right-2.5 top-2.5 h-7 w-7' : 'right-3 top-3 h-8 w-8'}`}
            onClick={onClose}
            aria-label={t('dialogs.closeDialog')}
          >
            <X className="h-4 w-4" />
          </button>
          <div
            className={`dashboard-title pr-10 font-semibold text-white ${compact ? 'text-sm' : 'text-lg'}`}
          >
            {title}
          </div>
          {description ? (
            <div
              className={`mt-1 text-slate-300 ${compact ? 'text-[11px] leading-4' : 'text-xs leading-5'}`}
            >
              {description}
            </div>
          ) : null}
        </div>
      ) : null}
      {children ? <div className={bodyClassName ?? 'px-4 py-4'}>{children}</div> : null}
      {footer ? (
        <div
          className={`${uniformSurface ? '' : 'border-t border-slate-700/80 bg-slate-900/98'} px-4 py-4 ${footerClassName ?? ''}`.trim()}
        >
          {footer}
        </div>
      ) : null}
    </div>
  );
});
