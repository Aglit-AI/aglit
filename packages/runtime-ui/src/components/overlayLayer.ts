import { createContext } from 'react';

// React context survives portals, so child overlays can stay above their launcher.
export const OverlayLayerContext = createContext(0);
