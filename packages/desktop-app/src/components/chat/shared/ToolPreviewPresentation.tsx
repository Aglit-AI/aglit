import { type ReactNode, createContext, useContext } from 'react';

import type { ToolPresentationModel } from '../../../stores/toolPresentationStore';

const ToolPreviewPresentationContext = createContext<ToolPresentationModel | null>(null);

export const ToolPreviewPresentationProvider = ({
  presentation,
  children,
}: {
  presentation: ToolPresentationModel;
  children: ReactNode;
}) => (
  <ToolPreviewPresentationContext.Provider value={presentation}>
    {children}
  </ToolPreviewPresentationContext.Provider>
);

export const useToolPreviewPresentation = (): ToolPresentationModel | null =>
  useContext(ToolPreviewPresentationContext);
