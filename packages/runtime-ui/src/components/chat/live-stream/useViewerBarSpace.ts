import { createContext, useLayoutEffect, useState } from 'react';

/** The stream owns the media actions. The page owns the common flex row. */
export const StreamToolbarContext = createContext<HTMLDivElement | null>(null);

// Flex handles positioning. Observe just the space allocated to the viewer
// group so it can switch between labels, icons and the compact menu.
export function useViewerBarSpace() {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number>();
  useLayoutEffect(() => {
    if (!element) return;
    const update = () => setWidth(element.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return { setElement, width };
}
