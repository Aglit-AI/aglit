/**
 * DialogOverlayApp
 *
 * Floating panel window on the LEFT side of the session overlay.
 * Used to render expanded dialogs (live streams, settings, etc.) that would be
 * cramped in the small session overlay windows.
 */
import { useCallback, useEffect, useState } from 'react';

import { useLiveStreamStore } from '../../stores/liveStreamStore';
import { LiveStreamWindow } from '../chat/live-stream/LiveStreamWindow';

// Local type for the dialog overlay API (avoids global type conflicts)
interface DialogOverlayAPI {
  hideDialogOverlay: () => Promise<{ success: boolean }>;
  onDialogOverlayShow: (
    callback: (data: {
      sourceWindowKey: string;
      dialogType: string;
      dialogProps?: Record<string, unknown>;
    }) => void
  ) => () => void;
  onDialogOverlayHide: (callback: () => void) => () => void;
}

function getDialogOverlayAPI(): DialogOverlayAPI | null {
  const api = (window as { avatarOverlayAPI?: DialogOverlayAPI }).avatarOverlayAPI;
  return api ?? null;
}

interface DialogState {
  isVisible: boolean;
  dialogType: string | null;
  dialogProps: Record<string, unknown> | null;
  sourceWindowKey: string | null;
}

export function DialogOverlayApp() {
  const [dialogState, setDialogState] = useState<DialogState>({
    isVisible: false,
    dialogType: null,
    dialogProps: null,
    sourceWindowKey: null,
  });

  // Handle close
  const handleClose = useCallback(() => {
    getDialogOverlayAPI()?.hideDialogOverlay();
    setDialogState({
      isVisible: false,
      dialogType: null,
      dialogProps: null,
      sourceWindowKey: null,
    });
  }, []);

  // Handle escape key to close
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dialogState.isVisible) {
        handleClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [dialogState.isVisible, handleClose]);

  // Listen for show/hide events from main process
  useEffect(() => {
    const api = getDialogOverlayAPI();
    if (!api) {
      console.error('[DialogOverlay] API not available');
      return;
    }

    const unsubShow = api.onDialogOverlayShow(data => {
      console.log('[DialogOverlay] Show dialog:', data);
      setDialogState({
        isVisible: true,
        dialogType: data.dialogType,
        dialogProps: data.dialogProps ?? null,
        sourceWindowKey: data.sourceWindowKey,
      });
    });

    const unsubHide = api.onDialogOverlayHide(() => {
      console.log('[DialogOverlay] Hide dialog');
      setDialogState({
        isVisible: false,
        dialogType: null,
        dialogProps: null,
        sourceWindowKey: null,
      });
    });

    return () => {
      unsubShow();
      unsubHide();
    };
  }, []);

  // Don't render anything if not visible
  if (!dialogState.isVisible) {
    return null;
  }

  // Render dialog based on type
  return (
    <div
      className="w-full h-full flex flex-col overflow-hidden"
      style={{
        background: 'rgba(15, 23, 42, 0.95)',
        borderRadius: '12px',
        border: '1px solid rgba(148, 163, 184, 0.25)',
        boxShadow: '0 4px 24px rgba(0, 0, 0, 0.4)',
      }}
    >
      {/* Header with close button - matches stream dock styling */}
      <div
        className="flex items-center justify-between px-3 py-2 border-b border-slate-700/60 drag-region"
        style={{ background: 'rgba(30, 41, 59, 0.8)' }}
      >
        <span className="text-slate-300 text-sm font-medium no-drag">
          {dialogState.dialogType === 'live-stream' && 'Live Stream'}
          {dialogState.dialogType === 'settings' && 'Settings'}
          {dialogState.dialogType === 'rename' && 'Rename Session'}
          {!['live-stream', 'settings', 'rename'].includes(dialogState.dialogType ?? '') &&
            dialogState.dialogType}
        </span>
        <button
          onClick={handleClose}
          className="no-drag p-1 rounded hover:bg-slate-700/60 transition-colors"
        >
          <svg
            className="w-4 h-4 text-slate-400"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>
      </div>

      {/* Content area */}
      <div className="flex-1 overflow-auto p-2">
        {dialogState.dialogType === 'live-stream' && (
          <ExpandedLiveStream
            sessionId={dialogState.dialogProps?.sessionId as string}
            streamId={dialogState.dialogProps?.streamId as string}
          />
        )}
        {dialogState.dialogType !== 'live-stream' && (
          <div className="text-slate-400 text-sm p-4">
            Dialog content for: {dialogState.dialogType}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Expanded live stream view
 */
function ExpandedLiveStream({ sessionId, streamId }: { sessionId: string; streamId: string }) {
  // Get stream data from store
  const liveEntry = useLiveStreamStore(
    useCallback(
      state => (sessionId ? (state.streams[sessionId]?.[streamId] ?? null) : null),
      [sessionId, streamId]
    )
  );

  if (!liveEntry) {
    return (
      <div className="w-full h-full flex items-center justify-center">
        <div className="animate-pulse w-8 h-8 rounded-full bg-slate-700" />
      </div>
    );
  }

  return (
    <div className="w-full h-full">
      <LiveStreamWindow
        event={liveEntry}
        variant="full"
        placement="side"
        showControls={true}
        compact={false}
      />
    </div>
  );
}
