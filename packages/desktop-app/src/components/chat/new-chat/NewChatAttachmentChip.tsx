import React from 'react';

import { Paperclip, X } from 'lucide-react';

interface NewChatAttachmentChipProps {
  name: string;
  subtitle?: string | null;
  iconSrc?: string | null;
  onRemove: () => void;
}

export const NewChatAttachmentChip = React.memo(function NewChatAttachmentChip({
  name,
  subtitle,
  iconSrc,
  onRemove,
}: NewChatAttachmentChipProps) {
  return (
    <div className="inline-flex max-w-full items-center gap-2 rounded-2xl border border-sky-400/35 bg-sky-500/10 px-3 py-2 text-sm text-slate-700 dark:text-sky-100">
      {iconSrc ? (
        <img src={iconSrc} alt="" className="h-7 w-7 flex-shrink-0 rounded-lg object-contain" />
      ) : (
        <div className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg bg-sky-500/15 text-sky-500 dark:text-sky-200">
          <Paperclip size={14} />
        </div>
      )}
      <div className="min-w-0">
        <div className="truncate font-medium">{name}</div>
        {subtitle ? (
          <div className="truncate text-xs text-slate-500 dark:text-sky-200/70">{subtitle}</div>
        ) : null}
      </div>
      <button
        type="button"
        onClick={onRemove}
        className="rounded-full p-1 text-slate-400 transition-colors hover:bg-sky-500/15 hover:text-slate-700 dark:text-sky-200/70 dark:hover:text-white"
        aria-label="Remove attachment"
      >
        <X size={12} />
      </button>
    </div>
  );
});
