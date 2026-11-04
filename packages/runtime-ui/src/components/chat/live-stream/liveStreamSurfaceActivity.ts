import { createContext } from 'react';

// Layout hosts can suspend hidden media without unmounting chat/input state.
export const LiveStreamSurfaceActivity = createContext(true);
