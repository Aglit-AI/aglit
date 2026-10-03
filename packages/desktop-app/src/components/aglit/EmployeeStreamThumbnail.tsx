import { SecureImage } from '@/components/shared/SecureMedia';
import { useDocumentVisibility } from '@/hooks/useDocumentVisibility';
import {
  appendEmployeePreviewRefreshParam,
  useEmployeePreviewRefresh,
} from '@/hooks/useEmployeePreviewRefresh';

import { MonitorSmartphone } from 'lucide-react';

import { StreamPreviewThumbnailFrame } from '../chat/live-stream/StreamPreviewThumbnailFrame';
import { DesktopPlatformIcon, normalizeDesktopPlatform } from '../chat/shared/DesktopPlatformIcon';
import { isDeviceLatestFrameRequest } from '../shared/deviceLatestFrame';
import type { RemoteHeaderDeviceOption } from './RemoteDeviceSelector';

export const normalizeDevicePreviewSrc = (
  src: string,
  options: { deviceId: string; workspaceId: string }
): string => {
  const trimmed = src.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
    return trimmed;
  }

  try {
    const baseOrigin =
      typeof window !== 'undefined' ? window.location.origin : 'http://aglit.local';
    const url = new URL(trimmed, baseOrigin);
    const devicesProxyMatch = url.pathname.match(
      /^\/devices\/([^/]+)\/remote-access\/api\/session-assets\/(.+)$/i
    );
    if (devicesProxyMatch) {
      const encodedRest = devicesProxyMatch[2] ?? '';
      url.pathname = `/remote-access/api/session-assets/${encodedRest}`;
      url.searchParams.set('deviceId', options.deviceId);
      url.searchParams.set('workspaceId', options.workspaceId);
    } else if (url.pathname.startsWith('/session-assets/')) {
      url.pathname = `/remote-access/api${url.pathname}`;
      url.searchParams.set('deviceId', options.deviceId);
      url.searchParams.set('workspaceId', options.workspaceId);
    } else if (url.pathname.startsWith('/remote-access/api/session-assets/')) {
      url.searchParams.set('deviceId', options.deviceId);
      url.searchParams.set('workspaceId', options.workspaceId);
    }

    if (
      url.pathname ===
      '/remote-access/api/session-assets/root-agent/device-latest-frame/desktop/latest.png'
    ) {
      url.pathname =
        '/remote-access/api/session-assets/sessions/device-latest-frame/desktop/latest.png';
      url.searchParams.set('agentId', 'root-agent');
      url.searchParams.set('deviceId', options.deviceId);
      url.searchParams.set('workspaceId', options.workspaceId);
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
  return <MonitorSmartphone className="h-5 w-5 text-neutral-500" aria-label={label} />;
}

export function EmployeeStreamThumbnail({
  src,
  platform,
  displayName,
  selected,
  className = 'h-12 w-16 rounded-[10px]',
  onError,
}: EmployeeStreamThumbnailProps) {
  const refreshVersion = useEmployeePreviewRefresh(Boolean(src && isDeviceLatestFrameRequest(src)));
  const refreshedSrc = src ? appendEmployeePreviewRefreshParam(src, refreshVersion) : undefined;
  return (
    <StreamPreviewThumbnailFrame
      className={`bg-neutral-100 text-neutral-800 ${className}`}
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
      {src ? (
        <SecureImage
          src={refreshedSrc}
          alt=""
          className="h-full w-full object-cover"
          draggable={false}
          fallback={<PlatformFallback platform={platform} />}
          onError={onError}
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center">
          <PlatformFallback platform={platform} />
        </div>
      )}
    </StreamPreviewThumbnailFrame>
  );
}

export function resolveEmployeeDesktopPreview(
  device: RemoteHeaderDeviceOption,
  selectedWorkspaceId?: string | null
): { workspaceId: string; src: string | null } {
  const workspaceId =
    device.managedWorkspaces?.find(workspace => workspace.workspaceId === selectedWorkspaceId)
      ?.workspaceId ||
    device.managedWorkspaces?.find(workspace => workspace.workspaceId)?.workspaceId ||
    selectedWorkspaceId ||
    '';
  const rawPreview = device.lastDesktopFrameUrl?.trim();
  return {
    workspaceId,
    src:
      workspaceId && rawPreview
        ? appendDevicePreviewVersionParam(
            normalizeDevicePreviewSrc(rawPreview, { deviceId: device.deviceId, workspaceId }),
            device.lastDesktopFrameUpdatedAt
          )
        : null,
  };
}

/** Warm the same authenticated, versioned image cache used by the recent-chat rows. */
export function EmployeeDesktopPreviewPrefetch({
  devices,
  workspaceId,
}: {
  devices: readonly RemoteHeaderDeviceOption[];
  workspaceId?: string | null;
}) {
  const visible = useDocumentVisibility();
  const sources = Array.from(
    new Set(
      devices
        .map(device => resolveEmployeeDesktopPreview(device, workspaceId).src)
        .filter((src): src is string => Boolean(src))
    )
  ).slice(0, 8);
  const refreshVersion = useEmployeePreviewRefresh(sources.some(isDeviceLatestFrameRequest));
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
