import { useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';

import { Dialog } from '../Dialog';
import { SketchLiveStreamWindow } from './live-stream/SketchLiveStreamWindow';
import {
  SKETCH_APP_ID,
  SKETCH_APP_NAME,
  SKETCH_WINDOW_NAME,
  createSketchCanvasId,
} from './sketch/sketchConstants';

export function SketchCaptureDialog({
  sessionId,
  attachmentStorageKey,
  onClose,
}: {
  sessionId: string;
  attachmentStorageKey?: string;
  onClose: () => void;
}) {
  const [event] = useState<LiveStream>(() => {
    const streamId = createSketchCanvasId();
    const now = Date.now();
    return {
      streamId,
      sessionId,
      appId: SKETCH_APP_ID,
      appName: SKETCH_APP_NAME,
      windowId: streamId,
      windowName: SKETCH_WINDOW_NAME,
      employeeId: 'local',
      timestamp: now,
      createdAt: now,
      updatedAt: now,
      status: 'running',
      frames: [],
      annotations: [],
    };
  });
  return (
    <Dialog
      isOpen
      fullScreenOnCompact
      onClose={onClose}
      title="Sketch"
      className="data-[dialog-layout=modal]:h-[min(80vh,800px)] data-[dialog-layout=modal]:!max-w-5xl"
      contentClassName="flex h-full min-h-0 flex-col !p-0"
    >
      <SketchLiveStreamWindow
        event={event}
        attachmentSessionId={sessionId}
        attachmentStorageKey={attachmentStorageKey}
        onClose={onClose}
        className="!min-h-0 !rounded-none !border-0"
      />
    </Dialog>
  );
}
