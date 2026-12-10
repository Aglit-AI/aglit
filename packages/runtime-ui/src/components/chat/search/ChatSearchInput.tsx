import React from 'react';

import { Search, X } from 'lucide-react';

type ChatSearchInputProps = {
  value: string;
  onChange: (value: string) => void;
  onClear: () => void;
  placeholder: string;
  ariaLabel?: string;
  searching?: boolean;
  className?: string;
  inputClassName?: string;
  onFocus?: () => void;
  autoFocus?: boolean;
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
};

/** The chat search field used by Recent chats and the header search bar. */
export function ChatSearchInput({
  value,
  onChange,
  onClear,
  placeholder,
  ariaLabel,
  searching = false,
  className = '',
  inputClassName = 'h-9 text-xs',
  onFocus,
  onKeyDown,
  autoFocus = false,
}: ChatSearchInputProps) {
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  // Focus after the opening animation; the page composer may claim focus first.
  React.useEffect(() => {
    if (!autoFocus) return;
    const timer = window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 120);
    return () => window.clearTimeout(timer);
  }, [autoFocus]);
  return (
    <div className={`aglit-chat-search-input relative min-w-0 ${className}`}>
      <Search
        size={14}
        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500"
        aria-hidden="true"
      />
      <input
        type="search"
        value={value}
        onChange={event => onChange(event.target.value)}
        onFocus={onFocus}
        ref={inputRef}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        className={`w-full rounded-full border border-neutral-200 bg-neutral-100 pl-8 pr-8 text-neutral-900 placeholder-neutral-500 transition-colors focus:border-blue-300 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-100 [&::-webkit-search-cancel-button]:hidden ${inputClassName}`}
      />
      {searching ? (
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2" aria-hidden="true">
          <span className="block h-3 w-3 animate-spin rounded-full border border-neutral-500 border-t-transparent" />
        </span>
      ) : value ? (
        <button
          type="button"
          onClick={onClear}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-500 transition-colors hover:text-neutral-800"
          aria-label="Clear search"
        >
          <X size={14} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
