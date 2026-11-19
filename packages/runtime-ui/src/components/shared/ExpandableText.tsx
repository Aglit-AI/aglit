import { type ReactNode, useState } from 'react';

import { Dialog } from '../Dialog';

interface ExpandableTextProps {
  text: string;
  title: string;
  className?: string;
  children?: ReactNode;
}

/** Two-line card text with the complete, selectable text in a shared dialog. */
export function ExpandableText({ text, title, className = '', children }: ExpandableTextProps) {
  const [isOpen, setIsOpen] = useState(false);
  if (!text) return null;

  return (
    <span className="block min-w-0 flex-1" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <button
        type="button"
        aria-label={`Read full text: ${title}`}
        aria-haspopup="dialog"
        className={`block w-full min-w-0 text-left rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 ${className}`}
        onClick={event => {
          event.preventDefault();
          setIsOpen(true);
        }}
      >
        <span className="line-clamp-2 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{text}</span>
      </button>
      {isOpen ? (
        <Dialog isOpen onClose={() => setIsOpen(false)} title={title} showHeaderIcon={false} maxWidth="lg">
          <div className="whitespace-pre-wrap break-words text-sm leading-6 text-neutral-800 [overflow-wrap:anywhere]">{text}</div>
          {children}
        </Dialog>
      ) : null}
    </span>
  );
}
