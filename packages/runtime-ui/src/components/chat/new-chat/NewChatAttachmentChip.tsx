import React from 'react';

import { Paperclip, X } from 'lucide-react';

interface NewChatAttachmentChipProps {
  name: string;
  subtitle?: string | null;
  iconSrc?: string | null;
  showPreviewIcon?: boolean;
  onRemove: () => void;
}

export const NewChatAttachmentChip = React.memo(function NewChatAttachmentChip({
  name,
  subtitle,
  iconSrc,
  showPreviewIcon = false,
  onRemove,
}: NewChatAttachmentChipProps) {
  return (
    <div className="inline-flex max-w-full items-center gap-2 rounded-xl border border-[var(--aglit-new-chat-hairline-strong)] bg-[var(--aglit-new-chat-attachment-surface,var(--aglit-color-surface))] px-2.5 py-1.5 text-xs text-[var(--aglit-color-text)] shadow-sm">
      {iconSrc ? (
        <img
          src={iconSrc}
          alt=""
          className={`h-7 w-7 flex-shrink-0 rounded-md border border-sky-100 ${
            showPreviewIcon ? 'object-cover' : 'object-contain'
          }`}
        />
      ) : (
        <div className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md bg-sky-50 text-sky-700">
          <Paperclip size={11} />
        </div>
      )}
      <div className="min-w-0">
        <div className="truncate text-[11px] font-medium">{name}</div>
        {subtitle ? <div className="truncate text-[10px] text-neutral-600">{subtitle}</div> : null}
      </div>
      <button
        type="button"
        onClick={onRemove}
        className="rounded-full p-0.5 text-[var(--aglit-color-secondary)] transition-colors hover:bg-[var(--aglit-new-chat-focus)] hover:text-[var(--aglit-color-text)]"
        aria-label="Remove attachment"
      >
        <X size={10} />
      </button>
    </div>
  );
});
