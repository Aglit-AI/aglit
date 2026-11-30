import { useEffect, useRef, useState } from 'react';

// Relative imports: the web app compiles this file and does not map the '@/' alias.
import { SecureImage } from '../shared/SecureMedia';
import { useImageObjectUrl } from '../shared/imageObjectUrl';
import { useDocumentVisibility } from '../../hooks/useDocumentVisibility';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';
import {
  appendEmployeePreviewRefreshParam,
  useEmployeePreviewRefresh,
} from '../../hooks/useEmployeePreviewRefresh';

import { MonitorSmartphone } from 'lucide-react';

import { deviceDesktopPreviewSource } from '../chat/live-stream/deviceDesktopPreview';
import { StreamPreviewThumbnailFrame } from '../chat/live-stream/StreamPreviewThumbnailFrame';
import { DesktopPlatformIcon, normalizeDesktopPlatform } from '../chat/shared/DesktopPlatformIcon';
import { isDeviceLatestFrameRequest } from '../shared/deviceLatestFrame';
import type { RemoteHeaderDeviceOption } from './RemoteDeviceSelector';

export const normalizeDevicePreviewSrc = (
  src: string,
  options: { deviceId: string }
): string => {
  const trimmed = src.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
    return trimmed;
  }

  try {
    const baseOrigin =
      typeof window !== 'undefined' ? window.location.origin : 'http://aglit.local';
    const url = new URL(trimmed, baseOrigin);
    url.searchParams.delete('workspaceId');
    const devicesProxyMatch = url.pathname.match(
      /^\/devices\/([^/]+)\/remote-access\/api\/session-assets\/(.+)$/i
    );
    if (devicesProxyMatch) {
      const encodedRest = devicesProxyMatch[2] ?? '';
      url.pathname = `/remote-access/api/session-assets/${encodedRest}`;
      url.searchParams.set('deviceId', options.deviceId);
    } else if (url.pathname.startsWith('/session-assets/')) {
      url.pathname = `/remote-access/api${url.pathname}`;
      url.searchParams.set('deviceId', options.deviceId);
    } else if (url.pathname.startsWith('/remote-access/api/session-assets/')) {
      url.searchParams.set('deviceId', options.deviceId);
    }

    const legacyDevicePreview = deviceDesktopPreviewSource(options.deviceId, '', false, [url.pathname]);
    if (legacyDevicePreview) {
      const canonical = new URL(legacyDevicePreview, baseOrigin);
      url.pathname = '/remote-access/api' + canonical.pathname;
      url.searchParams.set('captureMode', 'cached');
    }
    if (
      legacyDevicePreview ||
      url.pathname === '/remote-access/api/session-assets/root-agent/device-latest-frame/desktop/latest.png' ||
      url.pathname === '/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png'
    ) {
      url.pathname =
        '/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png';
      url.searchParams.delete('employeeId');
      url.searchParams.set('deviceId', options.deviceId);
    }

    return /^https?:\/\//i.test(trimmed)
      ? url.toString()
      : `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return trimmed;
  }
};

export const appendDevicePreviewVersionParam = (
  src: string,
  version: string | null | undefined
): string => {
  const normalizedVersion = version?.trim();
  if (!src || !normalizedVersion || src.startsWith('data:') || src.startsWith('blob:')) {
    return src;
  }
  try {
    const url = new URL(
      src,
      typeof window !== 'undefined' ? window.location.origin : 'http://aglit.local'
    );
    url.searchParams.set('devicePreviewVersion', normalizedVersion);
    return /^https?:\/\//i.test(src) ? url.toString() : `${url.pathname}${url.search}${url.hash}`;
  } catch {
    const joiner = src.includes('?') ? '&' : '?';
    return `${src}${joiner}devicePreviewVersion=${encodeURIComponent(normalizedVersion)}`;
  }
};

// Keep a bounded last-painted frame while an authenticated refresh is pending.
// The authorization epoch and exact device/asset identity prevent cross-scope reuse.
const lastPaintedFrames = new Map<string,string>();
const MAX_PAINTED_FRAMES = 16;
const MAX_PAINTED_FRAME_BYTES = 8 * 1024 * 1024;
export function devicePreviewIdentity(src: string): string {
  if (!isDeviceLatestFrameRequest(src)) return src;
  const url = new URL(src, typeof window === 'undefined' ? 'http://aglit.local' : window.location.origin);
  url.searchParams.delete('employeePreviewRefresh');
  url.searchParams.delete('devicePreviewVersion');
  url.searchParams.sort();
  return url.href;
}
function rememberPaintedFrame(key:string, src:string) {
  if (!src.startsWith('data:image/') && !src.startsWith('blob:')) return;
  if (src.length > MAX_PAINTED_FRAME_BYTES) return;
  lastPaintedFrames.delete(key);
  lastPaintedFrames.set(key,src);
  let bytes = [...lastPaintedFrames.values()].reduce((sum,value)=>sum+value.length,0);
  while (lastPaintedFrames.size > MAX_PAINTED_FRAMES || bytes > MAX_PAINTED_FRAME_BYTES) {
    const oldest=lastPaintedFrames.keys().next().value!;
    bytes-=lastPaintedFrames.get(oldest)!.length;
    lastPaintedFrames.delete(oldest);
  }
}

type EmployeeStreamThumbnailProps = {
  src?: string | null;
  platform?: RemoteHeaderDeviceOption['platform'];
  displayName?: string;
  selected?: boolean;
  className?: string;
  onError?: () => void;
};

function PlatformFallback({ platform }: { platform?: RemoteHeaderDeviceOption['platform'] }) {
  const label = platform === 'mac' ? 'Mac' : platform === 'win' ? 'Windows' : 'Desktop';
  return <MonitorSmartphone className="h-5 w-5 text-[var(--aglit-color-secondary)]" aria-label={label} />;
}

export function EmployeeStreamThumbnail({
  src,
  platform,
  displayName,
  selected,
  className = 'h-12 w-16 rounded-[10px]',
  onError,
}: EmployeeStreamThumbnailProps) {
  const authorizationEpoch = useRemoteScopeStore(state => state.cacheEpoch);
  const previewKey = src && isDeviceLatestFrameRequest(src)
    ? JSON.stringify([authorizationEpoch,devicePreviewIdentity(src)]) : null;
  const [paintedFrame,setPaintedFrame] = useState<{key:string;src:string}>();
  const cachedFrame = previewKey
    ? paintedFrame?.key === previewKey ? paintedFrame.src : lastPaintedFrames.get(previewKey)
    : undefined;
  // SecureImage paints through a revocable blob URL; remember its data URL instead.
  const cachedFrameSrc = useImageObjectUrl(cachedFrame);
  const latestDataFrameRef = useRef<string | undefined>(undefined);
  const frameRef = useRef<HTMLDivElement>(null);
  const [inViewport, setInViewport] = useState(false);
  const [hasEnteredViewport, setHasEnteredViewport] = useState(false);
  useEffect(() => {
    const element = frameRef.current;
    if (!element) return;
    const updateVisibility = (visible: boolean) => {
      setInViewport(visible);
      if (visible) setHasEnteredViewport(true);
    };
    if (typeof IntersectionObserver === 'undefined') {
      updateVisibility(true);
      return;
    }
    // Start nearby previews before scrolling reveals them; clipped menus stay idle.
    const observer = new IntersectionObserver(
      entries => updateVisibility(entries.some(entry => entry.isIntersecting)),
      { rootMargin: '128px' }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const pageVisible = useDocumentVisibility();
  const refreshVersion = useEmployeePreviewRefresh(
    Boolean(src && isDeviceLatestFrameRequest(src) && inViewport)
  );
  const displayedSource = useRef<{ source: string | null | undefined; url: string | undefined }>(undefined);
  if (inViewport && (pageVisible || displayedSource.current?.source !== src)) {
    displayedSource.current = {
      source: src,
      url: src ? appendEmployeePreviewRefreshParam(src, refreshVersion) : undefined,
    };
  }
  // Keep the already-loaded image while offscreen without initiating another fetch.
  const refreshedSrc =
    displayedSource.current?.source === src ? displayedSource.current?.url : undefined;
  return (
    <StreamPreviewThumbnailFrame
      frameRef={frameRef}
      className={`bg-[var(--aglit-color-raised)] text-[var(--aglit-color-text)] ${className}`}
      label={displayName}
      selected={selected}
      icon={
        displayName ? (
          <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
            <DesktopPlatformIcon
              platform={normalizeDesktopPlatform(platform)}
              className="h-full w-full"
            />
          </span>
        ) : undefined
      }
    >
      {/* Keep a visible device icon until the image itself paints, including decoding. */}
      <div className="absolute inset-0 flex items-center justify-center">
        <PlatformFallback platform={platform} />
      </div>
      {cachedFrameSrc ? <img data-device-preview-cache="true" src={cachedFrameSrc} alt="" aria-hidden="true"
        className="aglit-motion-fade absolute inset-0 h-full w-full object-cover" draggable={false} /> : null}
      {src && hasEnteredViewport && refreshedSrc ? (
        <SecureImage
          key={previewKey ?? src}
          src={refreshedSrc}
          loading="eager"
          alt=""
          className="aglit-motion-thumb absolute inset-0 h-full w-full object-cover"
          draggable={false}
          fallback={<></>}
          onError={onError}
          onSignedUrlReady={readySrc => {
            latestDataFrameRef.current = readySrc;
          }}
          onLoad={event => {
            event.currentTarget.dataset.painted = 'true';
            if (!previewKey) return;
            const loaded = event.currentTarget.currentSrc || event.currentTarget.src;
            const image = loaded.startsWith('blob:') ? latestDataFrameRef.current ?? '' : loaded;
            if (!image.startsWith('data:image/')) return;
            rememberPaintedFrame(previewKey,image);
            setPaintedFrame(previous => previous?.key === previewKey && previous.src === image
              ? previous : {key:previewKey,src:image});
          }}
        />
      ) : null}
    </StreamPreviewThumbnailFrame>
  );
}

export function resolveEmployeeDesktopPreview(
  device: RemoteHeaderDeviceOption
): { src: string | null } {
  const rawPreview = device.lastDesktopFrameUrl?.trim() || (
    device.deviceId?.trim()
      ? '/session-assets/sessions/device-latest-frame/desktop/latest.png?' +
        new URLSearchParams({ deviceId: device.deviceId, captureMode: 'cached' }).toString()
      : ''
  );
  return {
    src:
      rawPreview
        ? appendDevicePreviewVersionParam(
            normalizeDevicePreviewSrc(rawPreview, { deviceId: device.deviceId }),
            device.lastDesktopFrameUpdatedAt
          )
        : null,
  };
}

/** Warm the same authenticated, versioned image cache used by the recent-chat rows. */
export function EmployeeDesktopPreviewPrefetch({
  devices,
}: {
  devices: readonly RemoteHeaderDeviceOption[];
}) {
  const visible = useDocumentVisibility();
  const sources = Array.from(
    new Set(
      devices
        .map(device => resolveEmployeeDesktopPreview(device).src)
        .filter((src): src is string => Boolean(src))
    )
  ).slice(0, 8);
  // Warm once per metadata version, not on the live thumbnail's 30-second clock.
  // Visible thumbnails own periodic refreshes; hidden prefetches must not own a timer.
  const currentRefreshVersion = useEmployeePreviewRefresh(false);
  const [refreshVersion] = useState(currentRefreshVersion);
  if (!visible) return null;
  return (
    <div hidden aria-hidden="true">
      {sources.map(src => (
        <SecureImage
          key={src}
          src={appendEmployeePreviewRefreshParam(src, refreshVersion)}
          alt=""
        />
      ))}
    </div>
  );
}
