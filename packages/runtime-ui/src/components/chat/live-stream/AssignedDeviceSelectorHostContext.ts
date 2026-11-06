import { createContext } from 'react';

/** Host the current stream's device selector beside the page's project control. */
export const AssignedDeviceSelectorHostContext = createContext<HTMLDivElement | null>(null);
