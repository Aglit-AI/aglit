import { useEscapeToClose } from '@/hooks/useEscapeToClose';

import { type ReactNode, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

type AnchoredPanelPlacement = 'top-right' | 'bottom-right';

interface AnchoredPanelProps {
  isOpen: boolean;
  onClose: () => void;
  children: ReactNode;
  placement?: AnchoredPanelPlacement;
  widthClassName?: string;
  panelClassName?: string;
  containerClassName?: string;
  zIndex?: number;
}

export function AnchoredPanel({
  isOpen,
  onClose,
  children,
  placement = 'top-right',
  widthClassName,
  panelClassName,
  containerClassName,
  zIndex = 100015,
}: AnchoredPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEscapeToClose(isOpen, onClose, zIndex);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target)) {
        return;
      }
      onClose();
    };

    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [isOpen, onClose]);

  if (!isOpen || typeof document === 'undefined') {
    return null;
  }

  const placementClassName =
    placement === 'bottom-right'
      ? 'fixed inset-x-0 bottom-0 flex justify-end px-3 pb-3 sm:px-6 sm:pb-6'
      : 'fixed inset-x-0 top-0 flex justify-end px-3 pt-16 sm:px-6 sm:pt-20';

  return createPortal(
    <div
      className={`pointer-events-none ${placementClassName} ${containerClassName ?? ''}`.trim()}
      style={{ zIndex }}
    >
      <div
        ref={panelRef}
        className={`pointer-events-auto ${widthClassName ?? 'w-full max-w-[min(96vw,40rem)]'}`.trim()}
      >
        <div
          className={`overflow-hidden rounded-xl border border-white/12 bg-slate-950/94 shadow-[0_32px_100px_-42px_rgba(15,23,42,1)] backdrop-blur-xl ${
            panelClassName ?? ''
          }`.trim()}
        >
          {children}
        </div>
      </div>
    </div>,
    document.body
  );
}
