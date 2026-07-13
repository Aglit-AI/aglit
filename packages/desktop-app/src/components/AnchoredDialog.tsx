import { useTypedTranslation } from '@/i18n';

import { memo, useEffect, useRef } from 'react';

import { X } from 'lucide-react';

const liquidGlassTextClassName = 'aglit-liquid-glass-text';

export const anchoredDialogTopSectionClassName = 'border-b border-white/10 bg-black';
export const anchoredDialogFooterSectionClassName = 'border-t border-white/10 bg-black';
export const anchoredDialogSecondaryButtonClassName =
  'rounded-full border border-white/25 bg-black px-4 py-2 text-[11px] font-medium text-white transition hover:border-white/60 disabled:cursor-not-allowed disabled:opacity-50';
export const anchoredDialogPrimaryButtonClassName =
  'rounded-full border border-white bg-white px-4 py-2 text-[11px] font-semibold text-black shadow-[0_16px_30px_-20px_rgba(255,255,255,0.55)] transition hover:bg-neutral-200 disabled:cursor-not-allowed disabled:opacity-50';

export interface AnchoredDialogAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

interface AnchoredDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: React.ReactNode;
  description?: string;
  headerExtra?: React.ReactNode;
  widthClassName?: string;
  className?: string;
  bodyClassName?: string;
  headerClassName?: string;
  footerClassName?: string;
  compact?: boolean;
  hideHeader?: boolean;
  uniformSurface?: boolean;
  children?: React.ReactNode;
  content?: React.ReactNode;
  footer?: React.ReactNode;
  primaryAction?: AnchoredDialogAction;
  secondaryAction?: AnchoredDialogAction;
}

export const AnchoredDialog = memo(function AnchoredDialog({
  isOpen,
  onClose,
  title,
  description,
  headerExtra,
  widthClassName = 'w-[320px]',
  className,
  bodyClassName,
  headerClassName,
  footerClassName,
  compact = false,
  hideHeader = false,
  uniformSurface = false,
  children,
  content,
  footer,
  primaryAction,
  secondaryAction,
}: AnchoredDialogProps) {
  const { t } = useTypedTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (dialogRef.current?.contains(target)) {
        return;
      }
      if (
        target instanceof Element &&
        target.closest('[data-dialog-root="true"]') &&
        !dialogRef.current?.contains(target)
      ) {
        return;
      }
      onClose();
    };

    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const resolvedContent = content ?? children;
  const resolvedFooter =
    footer ??
    (primaryAction || secondaryAction ? (
      <div className="flex items-center justify-end gap-2">
        {secondaryAction ? (
          <button
            type="button"
            className={anchoredDialogSecondaryButtonClassName}
            onClick={secondaryAction.onClick}
            disabled={secondaryAction.disabled}
          >
            {secondaryAction.label}
          </button>
        ) : null}
        {primaryAction ? (
          <button
            type="button"
            className={anchoredDialogPrimaryButtonClassName}
            onClick={primaryAction.onClick}
            disabled={primaryAction.disabled}
          >
            {primaryAction.label}
          </button>
        ) : null}
      </div>
    ) : null);

  return (
    <div
      ref={dialogRef}
      className={`${widthClassName} overflow-hidden ${compact ? 'rounded-[22px]' : 'rounded-[28px]'} border border-white/15 bg-black shadow-[0_28px_84px_-38px_rgba(0,0,0,0.9)] backdrop-blur-xl ${className ?? ''}`.trim()}
    >
      {!hideHeader ? (
        <div
          className={`relative ${uniformSurface ? '' : anchoredDialogTopSectionClassName} ${compact ? 'px-3 py-3' : 'px-4 py-4'} ${headerClassName ?? ''}`.trim()}
        >
          <button
            type="button"
            className={`absolute inline-flex items-center justify-center rounded-full border border-white/20 bg-black text-neutral-300 transition hover:border-white/60 hover:text-white ${compact ? 'right-2.5 top-2.5 h-7 w-7' : 'right-3 top-3 h-8 w-8'}`}
            onClick={onClose}
            aria-label={t('dialogs.closeDialog')}
          >
            <X className="h-4 w-4" />
          </button>
          <div
            className={`${liquidGlassTextClassName} dashboard-title pr-10 font-semibold text-white ${compact ? 'text-sm' : 'text-lg'}`}
          >
            {title}
          </div>
          {description ? (
            <div
              className={`${liquidGlassTextClassName} mt-1 text-neutral-200 ${compact ? 'text-[11px] leading-4' : 'text-xs leading-5'}`}
            >
              {description}
            </div>
          ) : null}
          {headerExtra ? <div className={description ? 'mt-3' : 'mt-1'}>{headerExtra}</div> : null}
        </div>
      ) : null}
      {resolvedContent ? (
        <div className={bodyClassName ?? 'px-4 py-4'}>{resolvedContent}</div>
      ) : null}
      {resolvedFooter ? (
        <div
          className={`${uniformSurface ? '' : anchoredDialogFooterSectionClassName} px-4 py-4 ${footerClassName ?? ''}`.trim()}
        >
          {resolvedFooter}
        </div>
      ) : null}
    </div>
  );
});
