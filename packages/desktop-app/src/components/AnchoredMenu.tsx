import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';

import { AnchoredDialog } from './AnchoredDialog';

type AnchoredMenuSide = 'top' | 'bottom';
type AnchoredMenuAlign = 'start' | 'end';

interface AnchoredMenuProps {
  isOpen: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  side?: AnchoredMenuSide;
  align?: AnchoredMenuAlign;
  offset?: number;
  viewportPadding?: number;
  widthClassName?: string;
  className?: string;
  bodyClassName?: string;
  compact?: boolean;
  hideHeader?: boolean;
  children: ReactNode;
  zIndex?: number;
}

interface MenuPosition {
  left: number;
  top: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export function AnchoredMenu({
  isOpen,
  onClose,
  anchorRef,
  side = 'bottom',
  align = 'end',
  offset = 8,
  viewportPadding = 12,
  widthClassName = 'w-[220px]',
  className,
  bodyClassName = 'px-0 py-0.5',
  compact = true,
  hideHeader = true,
  children,
  zIndex = 100120,
}: AnchoredMenuProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState<MenuPosition | null>(null);

  useLayoutEffect(() => {
    if (!isOpen || typeof window === 'undefined') {
      setPosition(null);
      return;
    }

    const updatePosition = () => {
      const anchor = anchorRef.current;
      const panel = panelRef.current;
      if (!anchor || !panel) {
        return;
      }

      const rect = anchor.getBoundingClientRect();
      const panelWidth = panel.offsetWidth || 220;
      const panelHeight = panel.offsetHeight || 240;

      const leftBase = align === 'start' ? rect.left : rect.right - panelWidth;
      const maxLeft = Math.max(viewportPadding, window.innerWidth - panelWidth - viewportPadding);
      const left = clamp(leftBase, viewportPadding, maxLeft);

      const preferredTop = side === 'top' ? rect.top - panelHeight - offset : rect.bottom + offset;
      const fallbackTop = side === 'top' ? rect.bottom + offset : rect.top - panelHeight - offset;
      const maxTop = Math.max(viewportPadding, window.innerHeight - panelHeight - viewportPadding);
      const fitsPreferred =
        preferredTop >= viewportPadding &&
        preferredTop + panelHeight <= window.innerHeight - viewportPadding;
      const top = clamp(fitsPreferred ? preferredTop : fallbackTop, viewportPadding, maxTop);

      setPosition({ left, top });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [align, anchorRef, isOpen, offset, side, viewportPadding]);

  useLayoutEffect(() => {
    if (!isOpen || typeof document === 'undefined') {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (panelRef.current?.contains(target)) {
        return;
      }
      if (anchorRef.current?.contains(target)) {
        return;
      }
      onClose();
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [anchorRef, isOpen, onClose]);

  if (!isOpen || typeof document === 'undefined') {
    return null;
  }

  return ReactDOM.createPortal(
    <div className="fixed inset-0" style={{ zIndex }}>
      <div
        ref={panelRef}
        className="absolute"
        style={{
          left: position?.left ?? -9999,
          top: position?.top ?? -9999,
          visibility: position ? 'visible' : 'hidden',
        }}
      >
        <AnchoredDialog
          isOpen={isOpen}
          onClose={onClose}
          title=""
          widthClassName={widthClassName}
          bodyClassName={bodyClassName}
          compact={compact}
          hideHeader={hideHeader}
          className={
            className ??
            'border-slate-600/85 bg-[linear-gradient(180deg,rgba(15,23,42,0.92),rgba(2,6,23,0.96))] shadow-[0_28px_80px_-20px_rgba(0,0,0,0.92)] ring-1 ring-white/10 backdrop-blur-2xl'
          }
        >
          {children}
        </AnchoredDialog>
      </div>
    </div>,
    document.body
  );
}
