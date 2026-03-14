/**
 * StreamDockApp
 *
 * Floating window for live stream previews on the LEFT side of main overlay.
 * Has a draggable header that moves the entire overlay system.
 *
 * Receives stream data from the parent session overlay via IPC.
 */
import { memo, useCallback, useEffect, useMemo, useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';

import { resolveWebsiteDisplayContext } from '../chat/shared/toolPresentationModel';
import { useLiveStreamStore } from '../../stores/liveStreamStore';
import { LiveStreamWindow } from '../chat/live-stream/LiveStreamWindow';

// Local type for the stream dock API
interface StreamDockAPI {
  onStreamDockInit: (
    callback: (data: {
      sessionId: string | null;
      agentId: string;
      streams: Array<{ streamId: string; type: string; title?: string }>;
      streamData?: Record<string, unknown>;
    }) => void
  ) => () => void;
  onStreamDockUpdate: (
    callback: (data: {
      streams: Array<{ streamId: string; type: string; title?: string }>;
      streamData?: Record<string, unknown>;
    }) => void
  ) => () => void;
  showDialogOverlay: (
    dialogType: string,
    dialogProps?: Record<string, unknown>
  ) => Promise<{ success: boolean }>;
  setStreamDockIgnoreMouse?: (ignore: boolean) => Promise<{ success: boolean }>;
  openStreamInMainApp?: (streamId: string) => Promise<{ success: boolean }>;
}

function getStreamDockAPI(): StreamDockAPI | null {
  const api = (window as { avatarOverlayAPI?: StreamDockAPI }).avatarOverlayAPI;
  return api ?? null;
}

// Toggle click-through mode for the stream dock window
function setIgnoreMouse(ignore: boolean): void {
  const api = getStreamDockAPI();
  void api?.setStreamDockIgnoreMouse?.(ignore);
}

interface StreamInfo {
  streamId: string;
  type: string;
  title?: string;
}

export function StreamDockApp() {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [streamInfos, setStreamInfos] = useState<StreamInfo[]>([]);
  // Direct stream data from IPC for immediate rendering
  const [directStreamData, setDirectStreamData] = useState<Record<string, LiveStream>>({});

  // Initialize and listen for stream updates from parent window
  useEffect(() => {
    const api = getStreamDockAPI();
    if (!api) {
      console.error('[StreamDock] API not available');
      return;
    }

    const unsubInit = api.onStreamDockInit(data => {
      setSessionId(data.sessionId);
      setAgentId(data.agentId);
      setStreamInfos(data.streams);
      if (data.streamData) {
        setDirectStreamData(data.streamData as Record<string, LiveStream>);
      }
    });

    const unsubUpdate = api.onStreamDockUpdate(data => {
      setStreamInfos(data.streams);
      if (data.streamData) {
        setDirectStreamData(data.streamData as Record<string, LiveStream>);
      }
    });

    return () => {
      unsubInit();
      unsubUpdate();
    };
  }, []);

  // Memoize stream IDs to reduce re-renders
  const streamIds = useMemo(() => streamInfos.map(s => s.streamId), [streamInfos]);

  // Ensure window is click-through when there's no content to show
  const hasContent = agentId && streamIds.length > 0;
  useEffect(() => {
    if (!hasContent) {
      // Make window fully click-through when empty
      setIgnoreMouse(true);
    }
  }, [hasContent]);

  // Loading state - transparent to avoid flicker
  if (!hasContent) {
    return null;
  }

  // Show streams vertically stacked - floating style with header/footer
  // pt-8 adds space below the main window's header for dragging
  // The container itself is always click-through - only stream items capture clicks
  // overflow-y-auto enables scrolling when there are many streams
  return (
    <div className="stream-dock-container w-full h-full flex flex-col gap-2 px-1 pt-8 pb-1 overflow-y-auto">
      {streamIds.map(streamId => (
        <MemoizedStreamDockItem
          key={streamId}
          sessionId={sessionId}
          streamId={streamId}
          directData={directStreamData[streamId]}
        />
      ))}
    </div>
  );
}

/**
 * Individual stream item that fetches from the store
 * Memoized to prevent unnecessary re-renders
 */
const MemoizedStreamDockItem = memo(function StreamDockItem({
  sessionId,
  streamId,
  directData,
}: {
  sessionId: string | null;
  streamId: string;
  directData?: LiveStream;
}) {
  // Fetch stream data from store (synced via BroadcastChannel)
  const storeEntry = useLiveStreamStore(
    useCallback(
      state => (sessionId ? (state.streams[sessionId]?.[streamId] ?? null) : null),
      [sessionId, streamId]
    )
  );

  // Prefer store data once available (more up-to-date), use direct data only for initial render
  const liveEntry = storeEntry ?? directData;
  const browserWebsiteContext = useMemo(() => {
    if (!liveEntry) {
      return null;
    }
    const appId = typeof liveEntry.appId === 'string' ? liveEntry.appId.toLowerCase() : '';
    const appName = typeof liveEntry.appName === 'string' ? liveEntry.appName.toLowerCase() : '';
    const looksLikeBrowserApp =
      appId.includes('chrome') ||
      appId.includes('safari') ||
      appId.includes('firefox') ||
      appId.includes('edge') ||
      appName.includes('browser') ||
      appName.includes('chrome') ||
      appName.includes('safari') ||
      appName.includes('firefox') ||
      appName.includes('edge');
    if (!looksLikeBrowserApp) {
      return null;
    }
    return resolveWebsiteDisplayContext(liveEntry.tabName, liveEntry.windowName, liveEntry.appName);
  }, [liveEntry]);
  const overlayIcon = useMemo(() => {
    const appIcon =
      liveEntry && typeof liveEntry.appIcon === 'string' && liveEntry.appIcon.trim().length > 0
        ? liveEntry.appIcon.trim()
        : null;
    return browserWebsiteContext?.faviconUrl ?? appIcon;
  }, [browserWebsiteContext, liveEntry]);

  // Handle click - open stream in main app (closes overlay and shows stream fullscreen)
  const handleClick = useCallback(() => {
    const api = getStreamDockAPI();
    if (api?.openStreamInMainApp) {
      void api.openStreamInMainApp(streamId);
    }
  }, [streamId]);

  // If no data available, show placeholder
  if (!liveEntry) {
    return (
      <div
        className="w-full flex-shrink-0 rounded-md overflow-hidden flex items-center justify-center"
        style={{
          height: '160px',
          minHeight: '160px',
          background: 'rgba(15, 23, 42, 0.9)',
          border: '1px solid rgba(148, 163, 184, 0.2)',
        }}
      >
        <div className="animate-pulse w-6 h-6 rounded-full bg-slate-700" />
      </div>
    );
  }

  return (
    <div
      className="stream-dock-item relative w-full flex-shrink-0 rounded-md overflow-hidden cursor-pointer hover:ring-2 hover:ring-blue-500/50 transition-all"
      style={{
        // Match PREVIEW_HEIGHT_SIDE_COMPACT (170px) which LiveStreamWindow expects
        height: '160px',
        minHeight: '160px',
        background: 'rgba(15, 23, 42, 0.95)',
        border: '1px solid rgba(148, 163, 184, 0.25)',
        boxShadow: '0 2px 8px rgba(0, 0, 0, 0.3)',
      }}
      onClick={handleClick}
      onMouseEnter={() => setIgnoreMouse(false)}
      onMouseLeave={() => setIgnoreMouse(true)}
    >
      {overlayIcon ? (
        <div className="pointer-events-none absolute left-1.5 top-1.5 z-20 rounded-md border border-slate-700/80 bg-slate-900/90 p-1 shadow-sm">
          <img src={overlayIcon} alt="" className="h-4 w-4 object-contain" />
        </div>
      ) : null}
      <LiveStreamWindow event={liveEntry} variant="preview" showControls={false} compact={true} />
    </div>
  );
});
