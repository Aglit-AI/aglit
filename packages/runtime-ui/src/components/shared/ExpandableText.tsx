import { type ReactNode, useState } from 'react';

import { Dialog } from '../Dialog';
import { SecureImage } from './SecureMedia';

interface ExpandableTextProps {
  text: ReactNode;
  title: string;
  className?: string;
  children?: ReactNode;
  image?: { src: string; alt: string; previewOnly?: boolean };
}

/** Two-line card text with the complete, selectable text in a shared dialog. */
export function ExpandableText({ text, title, className = '', children, image }: ExpandableTextProps) {
  const [isOpen, setIsOpen] = useState(false);
  if (!text && !image) return null;

  return (
    <div className="block min-w-0 flex-1" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <div
        role="button"
        tabIndex={0}
        aria-label={`Read full text: ${title}`}
        aria-haspopup="dialog"
        className={`flex w-full min-w-0 cursor-pointer items-start gap-2 text-left rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500 ${className}`}
        onClickCapture={event => {
          event.preventDefault();
          event.stopPropagation();
          setIsOpen(true);
        }}
        onKeyDownCapture={event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          event.stopPropagation();
          setIsOpen(true);
        }}
      >
        <div className="line-clamp-2 min-w-0 flex-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{text}</div>
        {image ? <SecureImage src={image.src} alt={image.alt} loading="lazy" className="h-auto w-auto max-h-10 max-w-[40%] shrink-0 rounded border border-neutral-200 object-contain" /> : null}
      </div>
      {isOpen ? (
        <Dialog isOpen onClose={() => setIsOpen(false)} title={title} showHeaderIcon={false} maxWidth={image ? "4xl" : "lg"}>
          <div className="whitespace-pre-wrap break-words text-sm leading-6 text-neutral-800 [overflow-wrap:anywhere]">{text}</div>
          {image && !image.previewOnly ? <SecureImage src={image.src} alt={image.alt} className="mt-4 h-auto w-full rounded-lg object-contain" /> : null}
          {children}
        </Dialog>
      ) : null}
    </div>
  );
}
