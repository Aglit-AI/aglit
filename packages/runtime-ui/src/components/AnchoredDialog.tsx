import { useTypedTranslation } from '@/i18n';

import { memo, useEffect, useRef } from 'react';

import { X } from 'lucide-react';
import { Dialog } from './Dialog';
import { glassSecondaryClass } from './glass/LiquidGlass';

export const anchoredDialogTopSectionClassName = 'border-b border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)]';
export const anchoredDialogFooterSectionClassName = 'border-t border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)]';
export const anchoredDialogSecondaryButtonClassName =
  'rounded-full border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] px-4 py-2 text-[11px] font-medium text-[var(--aglit-color-text)] transition hover:bg-[var(--aglit-color-raised)] disabled:cursor-not-allowed disabled:opacity-50';
export const anchoredDialogPrimaryButtonClassName =
  'rounded-full border border-[var(--aglit-color-primary)] bg-[var(--aglit-color-primary)] px-4 py-2 text-[11px] font-semibold text-[var(--aglit-color-on-primary)] shadow-sm transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50';

export interface AnchoredDialogAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

interface AnchoredDialogProps {
  /** Standalone overlays delegate gestures, safe areas and scrolling to Dialog. */
  modal?: boolean;
  allowBackgroundInteraction?: boolean;
  zIndex?: number;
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
  /** Liquid glass (translucent, theme-aware) in place of the solid surface. */
  glass?: boolean;
  children?: React.ReactNode;
  content?: React.ReactNode;
  footer?: React.ReactNode;
  primaryAction?: AnchoredDialogAction;
  secondaryAction?: AnchoredDialogAction;
}

export const AnchoredDialog = memo(function AnchoredDialog({
  isOpen,
  onClose,
  modal = false,
  allowBackgroundInteraction = false,
  zIndex,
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
  glass = false,
  children,
  content,
  footer,
  primaryAction,
  secondaryAction,
}: AnchoredDialogProps) {
  const { t } = useTypedTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen || modal) {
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
  }, [isOpen, onClose, modal]);

  if (!isOpen && !modal) {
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

  if (modal) {
    return (
      <Dialog isOpen={isOpen} onClose={onClose} title={title}
        allowBackgroundInteraction={allowBackgroundInteraction}
        description={description} showHeaderIcon={false} zIndex={zIndex}
        maxWidth="3xl" contentClassName={bodyClassName}
        footer={resolvedFooter} footerClassName={footerClassName ?? 'px-4 py-3'}>
        {headerExtra}
        {resolvedContent}
      </Dialog>
    );
  }

  return (
    <div
      ref={dialogRef}
      data-appearance-surface="dialog"
      className={`${widthClassName} overflow-hidden ${compact ? 'rounded-[22px]' : 'rounded-[28px]'} ${glass ? 'aglit-glass' : 'border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] text-[var(--aglit-color-text)] shadow-[0_28px_84px_-38px_rgba(15,23,42,0.35)]'} ${className ?? ''}`.trim()}
    >
      {!hideHeader ? (
        <div
          className={`relative ${uniformSurface ? '' : anchoredDialogTopSectionClassName} ${compact ? 'px-3 py-3' : 'px-4 py-4'} ${headerClassName ?? ''}`.trim()}
        >
          <button
            type="button"
            className={`absolute inline-flex items-center justify-center rounded-full ${glass ? `${glassSecondaryClass} text-[var(--aglit-color-secondary)] hover:text-[var(--aglit-color-text)]` : 'border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] text-[var(--aglit-color-secondary)] hover:bg-[var(--aglit-color-raised)] hover:text-[var(--aglit-color-text)]'} transition ${compact ? 'right-2.5 top-2.5 h-7 w-7' : 'right-3 top-3 h-8 w-8'}`}
            onClick={onClose}
            aria-label={t('dialogs.closeDialog')}
          >
            <X className="h-4 w-4" />
          </button>
          <div
            className={`pr-10 font-semibold text-[var(--aglit-color-text)] [text-shadow:none] ${compact ? 'text-sm' : 'text-lg'}`}
          >
            {title}
          </div>
          {description ? (
            <div
              className={`mt-1 text-[var(--aglit-color-secondary)] [text-shadow:none] ${compact ? 'text-[11px] leading-4' : 'text-xs leading-5'}`}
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
