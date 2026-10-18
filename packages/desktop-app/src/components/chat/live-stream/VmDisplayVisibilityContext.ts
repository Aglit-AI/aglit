import { createContext } from 'react';

/** Presentation only. The live getter lets unmount cleanup distinguish an
 * explicit display close from the ordinary warm viewer handoff. */
export const VmDisplayVisibilityContext = createContext<{
  visible: boolean;
  isVisible: () => boolean;
  setVisible?: (visible: boolean) => void;
}>({ visible: true, isVisible: () => true });
