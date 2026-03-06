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
    <div className="inline-flex max-w-full items-center gap-1.5 rounded-xl border border-sky-400/30 bg-sky-500/10 px-2 py-1 text-xs text-slate-700 dark:text-sky-100">
      {iconSrc ? (
        <img src={iconSrc} alt="" className="h-5 w-5 flex-shrink-0 rounded-md object-contain" />
      ) : (
        <div className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md bg-sky-500/15 text-sky-500 dark:text-sky-200">
          <Paperclip size={11} />
        </div>
      )}
      <div className="min-w-0">
        <div className="truncate text-[11px] font-medium">{name}</div>
        {subtitle ? (
          <div className="truncate text-[10px] text-slate-500 dark:text-sky-200/70">{subtitle}</div>
        ) : null}
      </div>
      <button
        type="button"
        onClick={onRemove}
        className="rounded-full p-0.5 text-slate-400 transition-colors hover:bg-sky-500/15 hover:text-slate-700 dark:text-sky-200/70 dark:hover:text-white"
        aria-label="Remove attachment"
      >
        <X size={10} />
      </button>
    </div>
  );
});
