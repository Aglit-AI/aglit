import { type ReactNode, memo, useState } from 'react';

import { ExpandableSecureImage } from '../../shared/ExpandableSecureMedia';
import { ToolPreviewHeader } from '../tools/components/ToolPreviewHeader';

export type BrowserAlbumItem = {
  key: string;
  src?: string;
  title?: string;
  subtitle?: string;
  crop?: 'window' | 'tabs';
};

interface BrowserWindowAlbumProps {
  title: string;
  icon: ReactNode;
  items: BrowserAlbumItem[];
  fallback?: ReactNode;
  children?: ReactNode;
}

const AlbumTile = memo(({ item }: { item: BrowserAlbumItem }) => {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = item.src && failedSrc !== item.src ? item.src : undefined;
  const isTabStrip = item.crop === 'tabs';

  return (
    <li className="min-w-0">
      <div className="overflow-hidden rounded-xl border tool-preview-border tool-preview-surface shadow-[0_8px_18px_rgba(28,25,23,0.12)]">
        {src ? (
          <div
            className={
              isTabStrip
                ? 'h-[4.75rem] overflow-hidden tool-preview-code-surface'
                : 'aspect-[16/10] overflow-hidden tool-preview-raised'
            }
          >
            <ExpandableSecureImage
              src={src}
              alt={item.title || 'Browser window'}
              containerClassName="h-full w-full"
              className="h-full w-full object-cover object-top"
              onError={() => setFailedSrc(src)}
            />
          </div>
        ) : (
          <div
            className={
              isTabStrip
                ? 'flex h-[4.75rem] items-center tool-preview-code-surface px-3'
                : 'flex aspect-[16/10] items-center justify-center tool-preview-raised px-3'
            }
          >
            <span className="truncate text-[11px] tool-preview-secondary">
              {item.title || 'Browser window'}
            </span>
          </div>
        )}
        <div className="px-2.5 py-1.5">
          <div className="truncate text-[11px] font-medium tool-preview-text">
            {item.title || 'Browser window'}
          </div>
          {item.subtitle ? (
            <div className="truncate text-[10px] tool-preview-secondary">{item.subtitle}</div>
          ) : null}
        </div>
      </div>
    </li>
  );
});
AlbumTile.displayName = 'AlbumTile';

export const BrowserWindowAlbum = memo(
  ({ title, icon, items, fallback, children }: BrowserWindowAlbumProps) => {
    const visibleItems = items.slice(0, 8);
    if (visibleItems.length === 0) {
      return (
        <div className="space-y-2 tool-preview-text">
          <ToolPreviewHeader icon={icon} title={title} />
          {fallback}
        </div>
      );
    }

    const isTabStrip = visibleItems.every(item => item.crop === 'tabs');
    const columns =
      visibleItems.length === 1 || isTabStrip
        ? 'grid-cols-1'
        : visibleItems.length === 2
          ? 'grid-cols-2'
          : 'grid-cols-2 sm:grid-cols-3';

    return (
      <div className="space-y-2 tool-preview-text">
        <ToolPreviewHeader icon={icon} title={title} />
        <ul className={`grid ${columns} gap-2.5`}>
          {visibleItems.map(item => (
            <AlbumTile key={item.key} item={item} />
          ))}
        </ul>
        {children}
      </div>
    );
  }
);
BrowserWindowAlbum.displayName = 'BrowserWindowAlbum';
