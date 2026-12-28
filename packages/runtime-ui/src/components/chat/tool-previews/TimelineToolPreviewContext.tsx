import { type ReactNode, createContext, useContext } from 'react';

export const TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_PX = 120;
export const TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_CLASS = 'max-h-[120px]';

export function updatePreviewOverflowMask(viewport: HTMLElement): void {
  viewport.style.maskImage = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 2
    ? 'linear-gradient(to bottom, black calc(100% - 16px), transparent)'
    : '';
}

export type TimelineToolPreviewValue = {
  captureFileSource?: boolean;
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
