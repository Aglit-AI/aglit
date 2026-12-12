import { type ReactNode, useRef } from 'react';
import { HorizontalScrollbar } from '../../shared/HorizontalScrollbar';

/** One row of answer options that scrolls sideways: swipe, trackpad, or the hover-revealed bar. */
export function InputOptions({ children }: { children: ReactNode }) {
  const rowRef = useRef<HTMLDivElement>(null);
  return (
    <div className="aglit-input-options min-w-0">
      <div ref={rowRef} className="flex flex-nowrap gap-1.5 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {children}
      </div>
      <HorizontalScrollbar target={rowRef} label="Scroll answer options" />
    </div>
  );
}
