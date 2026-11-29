import { type ReactNode, useState } from 'react';

import { Dialog } from '../Dialog';
import { ExpandableSecureImage } from './ExpandableSecureMedia';
import { SecureImage } from './SecureMedia';

interface ExpandableTextProps {
  text: ReactNode;
  title: string;
  className?: string;
  children?: ReactNode;
  image?: { src: string; alt: string; previewOnly?: boolean; containThumbnail?: boolean };
}

/** Two-line card text with the complete, selectable text in a shared dialog. */
export function ExpandableText({ text, title, className = '', children, image }: ExpandableTextProps) {
  const [isOpen, setIsOpen] = useState(false);
  if (!text && !image) return null;

  return (
    <div className="block min-w-0 flex-1" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <div className={`flex w-full min-w-0 items-start gap-2 ${className}`}>
        {text || children ? (
          <button
            type="button"
            aria-label={`Read full text: ${title}`}
            aria-haspopup="dialog"
            className="line-clamp-2 min-w-0 flex-1 cursor-pointer whitespace-pre-wrap break-words rounded-sm text-left [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--aglit-color-focus)]"
            onClick={() => setIsOpen(true)}
          >
            {text || title}
          </button>
        ) : null}
        {image ? (
          <ExpandableSecureImage
            src={image.src}
            alt={image.alt}
            thumbnailMode={image.containThumbnail ? 'card-contain' : 'card'}
          />
        ) : null}
      </div>
      {isOpen ? (
        <Dialog isOpen onClose={() => setIsOpen(false)} title={title} showHeaderIcon={false} maxWidth={image ? "4xl" : "lg"}>
          <div className="whitespace-pre-wrap break-words text-sm leading-6 text-[var(--aglit-color-text)] [overflow-wrap:anywhere]">{text}</div>
          {image && !image.previewOnly ? <SecureImage src={image.src} alt={image.alt} className="mt-4 h-auto w-full rounded-lg object-contain" /> : null}
          {children}
        </Dialog>
      ) : null}
    </div>
  );
}
