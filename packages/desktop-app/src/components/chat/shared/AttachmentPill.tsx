import { memo } from 'react';

import { Paperclip, X } from 'lucide-react';

interface AttachmentPillProps {
  name: string;
  title?: string;
  iconSrc?: string | null;
  showPreviewIcon?: boolean;
  onClick?: () => void;
  onRemove?: () => void;
  removeLabel?: string;
  className?: string;
}

export const AttachmentPill = memo(function AttachmentPill({
  name,
  title,
  iconSrc,
  showPreviewIcon = false,
  onClick,
  onRemove,
  removeLabel = 'Remove attachment',
  className,
}: AttachmentPillProps) {
  const interactiveClass = onClick ? 'cursor-pointer hover:bg-sky-500/20' : '';

  return (
    <div
      className={`inline-flex max-w-full shrink-0 items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[11px] leading-none font-medium text-sky-100 ${interactiveClass} ${className ?? ''}`.trim()}
      title={title ?? name}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={
        onClick
          ? event => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onClick();
              }
            }
          : undefined
      }
    >
      {iconSrc ? (
        <img
          src={iconSrc}
          alt=""
          className={
            showPreviewIcon
              ? 'h-5 w-5 flex-shrink-0 rounded border border-sky-400/40 object-cover'
              : 'h-3 w-3 flex-shrink-0 rounded object-contain'
          }
        />
      ) : (
        <>
          {showPreviewIcon ? (
            <div className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded border border-sky-400/40 bg-sky-500/10">
              <Paperclip size={10} className="flex-shrink-0 text-sky-200" />
            </div>
          ) : (
            <Paperclip size={10} className="flex-shrink-0 text-sky-200" />
          )}
        </>
      )}
      <span className="max-w-[10rem] truncate">{name}</span>
      {onRemove ? (
        <button
          onClick={event => {
            event.stopPropagation();
            onRemove();
          }}
          type="button"
          className="rounded-full p-0.5 text-sky-200/80 transition-colors hover:bg-sky-500/20 hover:text-white"
          aria-label={removeLabel}
          title={removeLabel}
        >
          <X size={9} />
        </button>
      ) : null}
    </div>
  );
});
