import { Fragment, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { RegisteredDeviceDescriptor } from '@aglit-ai/types/device-registration';
import { AnchoredMenu } from '../../AnchoredMenu';
import { preserveEditableFocus } from '../../../utils/preserveEditableFocus';
import { nativeDeviceLabel, useNativeLocalDeviceId } from '../../../hooks/useNativeLocalDeviceId';
import { useRemoteBootstrapStore } from '../../../stores/remoteBootstrapStore';
import { EmployeeStreamThumbnail, normalizeDevicePreviewSrc, resolveEmployeeDesktopPreview } from '../../aglit/EmployeeStreamThumbnail';

export function AssignedDevicePreview({ device }: { device: RegisteredDeviceDescriptor }) {
  const computer = useRemoteBootstrapStore(state => state.remoteHeaderDevices.find(row => row.deviceId === device.deviceId));
  const src = device.availability === 'offline' ? null : computer
    ? resolveEmployeeDesktopPreview(computer).src
    : normalizeDevicePreviewSrc(
      `/session-assets/sessions/device-latest-frame/desktop/latest.png?${new URLSearchParams({ deviceId: device.deviceId, captureMode: 'cached' })}`,
      { deviceId: device.deviceId },
    );
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const unavailableReason = device.availability === 'offline' ? 'Device is offline'
    : !src ? 'No preview source for this device'
      : failedSrc === src ? 'The desktop frame could not be loaded' : null;

  return <span className="flex min-w-0 flex-col gap-0.5" onLoadCapture={() => setFailedSrc(null)}>
    {src ? <EmployeeStreamThumbnail src={src} platform={device.platform === 'other' ? undefined : device.platform} className="h-8 w-12 rounded-md"
      onError={() => setFailedSrc(src)} /> : null}
    {unavailableReason ? <span className="text-[10px] leading-3 text-neutral-500">
      Preview unavailable: {unavailableReason}
    </span> : null}
  </span>;
}

/** App-owned options keep the mobile keyboard open instead of opening an OS select sheet. */
const DEVICE_PICKER_TRIGGER_CLASS = {
  /** Raised card that matches the new-chat composer surface. */
  card: 'rounded-xl border border-[var(--aglit-new-chat-hairline)] bg-[var(--aglit-new-chat-surface)] text-[var(--aglit-new-chat-ink)] shadow-[var(--aglit-new-chat-raised-shadow)] focus-visible:ring-1 focus-visible:ring-[var(--aglit-new-chat-hairline-strong)]',
  /** Transparent white control that matches the other stream toolbar actions. */
  dock: 'rounded-xl border-0 bg-transparent text-white shadow-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/80',
} as const;

export function AssignedDevicePicker({ devices, selectedId, onSelect, children, notice, onRetry, pending, groupHeaders, onOpenChange, showDevicePreviews, appearance = 'card', rotated = false }: {
  devices: readonly RegisteredDeviceDescriptor[];
  selectedId: string | null | undefined;
  onSelect(deviceId: string): void;
  children: ReactNode;
  notice?: string | null;
  onRetry?: () => void;
  pending?: boolean;
  groupHeaders?: Readonly<Record<string, string>>;
  onOpenChange?: (open: boolean) => void;
  showDevicePreviews?: boolean;
  /** card on the composer; dock inside the dark stream toolbar. */
  appearance?: keyof typeof DEVICE_PICKER_TRIGGER_CLASS;
  /** Square trigger turned with a rotated stream. */
  rotated?: boolean;
}) {
  const localDeviceId = useNativeLocalDeviceId();
  const registeredComputers = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const options = useRef(new Map<string, HTMLButtonElement>());
  const keyboardOpen = useRef(false);
  const listId = useId();
  const selected = devices.find(device => device.deviceId === selectedId);
  useEffect(() => { onOpenChange?.(open); }, [open, onOpenChange]);
  useEffect(() => {
    if (open && keyboardOpen.current) {
      const initial = devices.find(device => device.deviceId === selectedId && device.availability !== 'offline') ??
        devices.find(device => device.availability !== 'offline');
      if (initial) options.current.get(initial.deviceId)?.focus();
    }
  }, [open, devices, selectedId]);
  return <>
    <button ref={anchor} type="button" disabled={pending} aria-label="Assigned device" aria-haspopup="listbox"
      aria-expanded={open} aria-controls={open ? listId : undefined} title={selected ? nativeDeviceLabel(selected.displayName, selected.deviceId, localDeviceId) : undefined}
      data-appearance={appearance}
      className={`flex min-w-0 items-center ${rotated ? 'h-11 w-11 shrink-0 rotate-90 justify-center' : 'h-10 min-h-10 gap-1.5 px-3 text-left'} font-[inherit] text-xs focus-visible:outline-none ${DEVICE_PICKER_TRIGGER_CLASS[appearance]}`}
      onPointerDown={preserveEditableFocus} onMouseDown={preserveEditableFocus}
      onClick={event => { keyboardOpen.current = event.detail === 0; setOpen(value => !value); }}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault(); keyboardOpen.current = true; setOpen(true);
        }
      }}>
      {children}{rotated ? null : <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />}
    </button>
    <AnchoredMenu isOpen={open} anchorRef={anchor} mobilePresentation="popover" align="start"
      onClose={() => { setOpen(false); if (keyboardOpen.current) anchor.current?.focus(); }}
      widthClassName="w-72" bodyClassName="p-1">
      <div id={listId} role="listbox" aria-label="Assigned devices"
        onPointerDownCapture={preserveEditableFocus} onMouseDownCapture={preserveEditableFocus}>
        {devices.map(device => {
          const appVersion = device.kind === 'laptop'
            ? registeredComputers.find(computer => computer.deviceId === device.deviceId)?.appVersion
            : undefined;
          return <Fragment key={device.deviceId}>
            {groupHeaders?.[device.deviceId] ? <div role="presentation" className="border-t border-neutral-200 px-3 pb-1 pt-3 text-xs font-semibold text-neutral-500 first:border-t-0 first:pt-2">{groupHeaders[device.deviceId]}</div> : null}
            <button type="button" role="option"
            ref={node => { if (node) options.current.set(device.deviceId, node); else options.current.delete(device.deviceId); }}
            aria-selected={device.deviceId === selectedId} disabled={device.availability === 'offline'}
            className={`block min-h-11 w-full rounded-lg px-3 py-2 text-left text-sm text-neutral-900 hover:bg-neutral-100 disabled:opacity-40 ${device.deviceId === selectedId ? 'bg-neutral-100 font-semibold' : ''}`}
            onClick={() => { onSelect(device.deviceId); setOpen(false); if (keyboardOpen.current) anchor.current?.focus(); }}
            onKeyDown={event => {
              const available = devices.filter(item => item.availability !== 'offline');
              const index = available.findIndex(item => item.deviceId === device.deviceId);
              const next = event.key === 'ArrowDown' ? (index + 1) % available.length :
                event.key === 'ArrowUp' ? (index - 1 + available.length) % available.length :
                event.key === 'Home' ? 0 : event.key === 'End' ? available.length - 1 : -1;
              if (next >= 0) { event.preventDefault(); options.current.get(available[next].deviceId)?.focus(); }
            }}>
            {nativeDeviceLabel(device.displayName, device.deviceId, localDeviceId)}{device.availability === 'offline' ? ' · Offline' : ''}
            {showDevicePreviews && device.platform ? <span className="block text-xs font-normal text-neutral-600">{device.platform}</span> : null}
            {showDevicePreviews ? <AssignedDevicePreview device={device} /> : null}
            {appVersion && <span className="block text-xs font-normal text-neutral-600">Runtime {appVersion}</span>}
          </button></Fragment>;
        })}
      </div>
      {notice ? <div className="border-t border-neutral-200 px-3 py-2 text-xs text-neutral-600">
        <p role="status">{notice}</p>
        {onRetry ? <button type="button" disabled={pending} className="mt-2 font-medium text-neutral-900 underline" onClick={onRetry}>Refresh computers</button> : null}
      </div> : null}
    </AnchoredMenu>
  </>;
}
