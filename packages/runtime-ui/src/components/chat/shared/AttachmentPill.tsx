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
  const interactiveClass = onClick ? 'cursor-pointer hover:bg-sky-50' : '';

  return (
    <div
      className={`inline-flex max-w-full shrink-0 items-center gap-1.5 rounded-full border border-sky-200 bg-white px-2.5 py-1.5 text-[11px] leading-none font-medium text-neutral-950 shadow-sm ${interactiveClass} ${className ?? ''}`.trim()}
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
              ? 'h-7 w-7 flex-shrink-0 rounded-md border border-sky-100 object-cover'
              : 'h-4 w-4 flex-shrink-0 rounded object-contain'
          }
        />
      ) : (
        <>
          {showPreviewIcon ? (
            <div className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md border border-sky-100 bg-sky-50">
              <Paperclip size={10} className="flex-shrink-0 text-sky-700" />
            </div>
          ) : (
            <Paperclip size={10} className="flex-shrink-0 text-sky-700" />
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
          className="rounded-full p-0.5 text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-950"
          aria-label={removeLabel}
          title={removeLabel}
        >
          <X size={9} />
        </button>
      ) : null}
    </div>
  );
});
