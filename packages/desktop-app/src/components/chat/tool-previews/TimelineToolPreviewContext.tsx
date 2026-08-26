import { type ReactNode, createContext, useContext } from 'react';

export type TimelineToolPreviewValue = {
  frameSrc?: string | null;
  frameTimestamp?: number | null;
  streamId?: string | null;
  streamSessionId?: string | null;
};

const TimelineToolPreviewContext = createContext<TimelineToolPreviewValue | null>(null);

export const TimelineToolPreviewProvider = ({
  children,
  value,
}: {
  children: ReactNode;
  value?: TimelineToolPreviewValue;
}) => (
  <TimelineToolPreviewContext.Provider value={value ?? {}}>
    {children}
  </TimelineToolPreviewContext.Provider>
);

export const useTimelineToolPreview = (): TimelineToolPreviewValue | null =>
  useContext(TimelineToolPreviewContext);

export const useIsTimelineToolPreview = (): boolean => useTimelineToolPreview() !== null;
