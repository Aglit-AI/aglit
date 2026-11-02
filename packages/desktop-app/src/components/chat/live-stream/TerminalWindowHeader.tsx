interface TerminalWindowHeaderProps {
  title: string;
  compact?: boolean;
  onExpand?: () => void;
}

/** Shared terminal chrome: fixed controls, with remaining width reserved for the title. */
export function TerminalWindowHeader({
  title,
  compact = false,
  onExpand,
}: TerminalWindowHeaderProps) {
  return (
    <div
      data-terminal-window-header
      className={`flex min-w-0 shrink-0 items-center gap-2 border-b border-[#252830] bg-[#202226] px-2 ${compact ? 'h-6' : 'h-8'}`}
    >
      <div className="flex shrink-0 items-center gap-1.5" data-terminal-window-controls>
        <span className="block h-2 w-2 flex-none rounded-full bg-[#ff5f56]" aria-hidden="true" />
        <span className="block h-2 w-2 flex-none rounded-full bg-[#ffbd2e]" aria-hidden="true" />
        {onExpand ? (
          <button
            type="button"
            onClick={event => {
              event.stopPropagation();
              onExpand();
            }}
            className="relative block h-2 w-2 flex-none rounded-full bg-[#27c93f] p-0 ring-offset-1 ring-offset-[#202226] before:absolute before:-inset-2 before:content-[''] hover:ring-1 hover:ring-[#72e386] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#72e386]"
            aria-label={`Expand ${title}`}
            title={`Expand ${title}`}
          />
        ) : (
          <span className="block h-2 w-2 flex-none rounded-full bg-[#27c93f]" aria-hidden="true" />
        )}
      </div>
      <span
        className={`min-w-0 flex-1 truncate font-medium text-[#b7bac2] ${compact ? 'text-[9px]' : 'text-xs'}`}
        title={title}
      >
        {title}
      </span>
    </div>
  );
}
