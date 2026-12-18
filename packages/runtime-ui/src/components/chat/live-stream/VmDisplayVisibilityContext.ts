import { createContext } from 'react';

// The persistent chat route is CSS-hidden when another page is selected.
// IntersectionObserver still reports its children as intersecting.
export const ChatSurfaceVisibleContext = createContext(true);

/** Presentation only. The live getter lets unmount cleanup distinguish an
 * explicit display close from the ordinary warm viewer handoff. */
export const VmDisplayVisibilityContext = createContext<{
  visible: boolean;
  isVisible: () => boolean;
  setVisible?: (visible: boolean) => void;
}>({ visible: true, isVisible: () => true });
