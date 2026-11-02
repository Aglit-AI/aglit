import { createContext, useContext } from 'react';

/** Supplied by the authenticated containing chat, never reconstructed from proof URLs. */
export interface ToolPreviewScope {
  agentId: string;
  sessionId: string;
  deviceId?: string | null;
}
export const ToolPreviewScopeContext = createContext<ToolPreviewScope | null>(null);
export const useToolPreviewScope = () => useContext(ToolPreviewScopeContext);
