import { useState } from 'react';
import { DesktopPlatformIcon, normalizeDesktopPlatform } from '../shared/DesktopPlatformIcon';

export type CurrentDeviceSummary = { displayName: string; platform?: string; icon?: string | null };

export function AssignedDeviceIcon({ src, className = 'h-5 w-5' }: { src?: string | null; className?: string }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (src && src !== failedSrc) return <img src={src} alt="" className={`${className} shrink-0 object-contain`} onError={() => setFailedSrc(src)} />;
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"
    data-testid="assigned-device-icon-fallback" className={`${className} shrink-0 text-neutral-600`}>
    <rect x="4" y="3" width="16" height="14" rx="2" /><path d="M8 21h8M12 17v4" />
  </svg>;
}

/** Presentation of the current stream only; this never grants selection or input authority. */
export function CurrentDevicePill({ device, notice }: { device: CurrentDeviceSummary; notice?: string | null }) {
  return <div className="min-w-0">
    <button type="button" disabled aria-label="Assigned device" title={notice || device.displayName}
      className="aglit-device-pill flex h-10 min-w-0 max-w-full items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-2.5 text-left text-xs text-neutral-900">
      {normalizeDesktopPlatform(device.platform) !== 'other'
        ? <DesktopPlatformIcon platform={normalizeDesktopPlatform(device.platform)} className="h-3.5 w-3.5 shrink-0 text-neutral-700" />
        : <AssignedDeviceIcon src={device.icon} className="h-3.5 w-3.5" />}
      <span className="flex min-w-0 flex-col">
        <span className="text-[10px] font-medium leading-3 text-neutral-500">Device</span>
        <span className="block max-w-40 truncate text-xs leading-4">{device.displayName}</span>
      </span>
    </button>
    {notice && <span role="status" className="sr-only">{notice}. Showing the current device.</span>}
  </div>;
}
