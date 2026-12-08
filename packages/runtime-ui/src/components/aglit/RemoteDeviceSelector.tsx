import { useEscapeToClose } from '../../hooks/useEscapeToClose';
import { isDeviceLiveReachable } from '../../utils/deviceReachability';

import { useEffect, useMemo, useRef, useState } from 'react';

import type { components } from '@aglit-ai/types/generated/public-api-types';
import { ChevronDown, Cpu, HardDrive, MemoryStick, MonitorSmartphone } from 'lucide-react';

export interface RemoteHeaderDeviceOption {
  deviceId: string;
  employeeId?: string;
  employeeTeam?: components['schemas']['PublicApiRemoteDesktopDevice']['employeeTeam'];
  vmRecovery?: components['schemas']['PublicApiRemoteDesktopDevice']['vmRecovery'];
  attachedDevices?: components['schemas']['PublicApiRemoteDesktopDevice']['attachedDevices'];
  deviceName: string;
  appVersion?: string;
  /** The computer reported that its Aglit account session ended. */
  accountSignedOutAt?: string;
  desktopLabel?: components['schemas']['PublicApiRemoteDesktopDevice']['desktopLabel'];
  isDemoComputer?: boolean;
  agentEmailBoxes?: Array<{
    employeeId?: string;
    actualEmail?: string;
    emailAlias?: string;
  }>;
  lastDesktopFrameUrl?: string;
  lastDesktopFrameUpdatedAt?: string;
  platform?: components['schemas']['PublicApiRemoteDesktopDevice']['platform'];
  enabled?: boolean;
  registrationType?: 'personal' | 'shared' | 'managed';
  shared?: boolean;
  owned?: boolean;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  tags?: string[];
  specs?: {
    modelName?: string;
    model?: string;
    hardwareModel?: string;
    productName?: string;
    marketingName?: string;
    architecture?: string;
    osVersion?: string;
    cpuModel?: string;
    cpuCores?: number;
    memoryGb?: number;
    storageGb?: number;
    storageFreeGb?: number;
    battery?: {
      available?: boolean;
      status?: 'unknown' | 'not_supported';
      percentage?: number;
      charging?: boolean;
      powerSource?: string;
    };
  };
  isHealthy?: boolean;
  lastSeen?: string;
}

const DEVICE_OFFLINE_AFTER_MS = 5 * 60 * 1000;

interface RemoteDeviceSelectorProps {
  devices: readonly RemoteHeaderDeviceOption[];
  selectedDeviceId: string;
  onRefreshDevices?: () => Promise<void> | void;
  onChange: (deviceId: string) => void;
}

type DeviceScopeSectionKey = 'demo' | 'company' | 'organization' | 'team' | 'personal';

type DeviceScopeSection = {
  key: DeviceScopeSectionKey;
  label: string;
  options: readonly RemoteHeaderDeviceOption[];
};

const getDeviceScopeSectionKey = (device: RemoteHeaderDeviceOption): DeviceScopeSectionKey => {
  const normalizedName = device.deviceName.trim().toLowerCase();
  if (
    normalizedName === 'demo mac' ||
    normalizedName === 'demo windows' ||
    normalizedName === 'demo linux' ||
    normalizedName.startsWith('demo ')
  ) {
    return 'demo';
  }
  if (device.scopeType === 'team' || device.teamId) {
    return 'team';
  }
  if (device.scopeType === 'organization' || device.organizationId) {
    return 'organization';
  }
  if (
    device.scopeType === 'company' ||
    device.companyId ||
    device.registrationType === 'shared' ||
    device.registrationType === 'managed' ||
    device.shared === true
  ) {
    return 'company';
  }
  return 'personal';
};

const DevicePlatformBrandIcon = ({
  platform,
  className,
}: {
  platform?: components['schemas']['PublicApiRemoteDesktopDevice']['platform'];
  className?: string;
}) => {
  if (platform === 'mac') {
    return (
      <svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="currentColor">
        <path d="M16.4 2.2c.1 1.1-.3 2.1-1 2.9-.8.9-1.9 1.5-3 1.4-.1-1.1.3-2.1 1-2.9.8-.9 1.9-1.5 3-1.4z" />
        <path d="M20.1 17.3c-.4.9-.7 1.3-1.2 2.1-.8 1.2-1.9 2.7-3.2 2.7-1.2 0-1.5-.8-3.1-.8s-2 .8-3.1.8c-1.4 0-2.4-1.3-3.2-2.5-2.2-3.3-2.4-7.2-1.1-9.3.9-1.5 2.4-2.4 3.8-2.4 1.5 0 2.4.8 3.6.8s1.9-.8 3.6-.8c1.3 0 2.7.7 3.6 2-3.2 1.8-2.7 6.3.4 7.4z" />
      </svg>
    );
  }
  if (platform === 'win') {
    return (
      <svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="currentColor">
        <path d="M3 5.1 10.7 4v7.3H3V5.1zm8.6-1.2L21 2.6v8.7h-9.4V3.9zM3 12.4h7.7v7.3L3 18.6v-6.2zm8.6 0H21v8.7l-9.4-1.3v-7.4z" />
      </svg>
    );
  }
  if (platform === 'linux') {
    return (
      <svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="currentColor">
        <circle cx="12" cy="12" r="2.6" />
        <circle cx="12" cy="4.8" r="2.1" />
        <circle cx="18.2" cy="15.6" r="2.1" />
        <circle cx="5.8" cy="15.6" r="2.1" />
        <path d="M10.8 7.2a5.6 5.6 0 0 0-3.2 5.6 3.5 3.5 0 0 1-2.2.1 7.8 7.8 0 0 1 4.4-7.7 3.4 3.4 0 0 0 1 2z" />
        <path d="M14.2 5.2a7.8 7.8 0 0 1 4.4 7.7 3.5 3.5 0 0 0-2.2-.1 5.6 5.6 0 0 0-3.2-5.6 3.4 3.4 0 0 0 1-2z" />
        <path d="M15.5 17.2a7.8 7.8 0 0 1-7 0 3.5 3.5 0 0 0 1.1-1.9 5.6 5.6 0 0 0 4.8 0 3.5 3.5 0 0 0 1.1 1.9z" />
      </svg>
    );
  }
  return <MonitorSmartphone className={className} aria-hidden="true" />;
};

const formatDeviceSpecsLine = (device: RemoteHeaderDeviceOption): string | null => {
  const parts: string[] = [];
  const osLabel =
    device.platform === 'mac' ? 'macOS' : device.platform === 'win' ? 'Windows' : 'Linux';
  const osVersion = device.specs?.osVersion?.trim();
  if (device.platform) {
    parts.push(osVersion ? `${osLabel} ${osVersion}` : osLabel);
  }
  if (device.specs?.architecture) {
    parts.push(device.specs.architecture);
  }
  if (device.specs?.cpuModel) {
    parts.push(device.specs.cpuModel);
  }
  return parts.length > 0 ? parts.join(' • ') : null;
};

const formatDeviceHardwareLine = (device: RemoteHeaderDeviceOption): string | null => {
  const parts: string[] = [];
  if (typeof device.specs?.memoryGb === 'number' && device.specs.memoryGb > 0) {
    parts.push(`${device.specs.memoryGb} GB RAM`);
  }
  if (typeof device.specs?.storageGb === 'number' && device.specs.storageGb > 0) {
    parts.push(
      typeof device.specs.storageFreeGb === 'number'
        ? `${device.specs.storageFreeGb} GB free / ${device.specs.storageGb} GB`
        : `${device.specs.storageGb} GB storage`
    );
  }
  if (typeof device.specs?.cpuCores === 'number' && device.specs.cpuCores > 0) {
    parts.push(`${device.specs.cpuCores} CPU cores`);
  }
  return parts.length > 0 ? parts.join(' • ') : null;
};

const formatDeviceLastSeen = (value: string | undefined): string | null => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    return null;
  }
  const diffMinutes = Math.max(0, Math.round((Date.now() - timestamp) / 60000));
  if (diffMinutes < 2) {
    return 'Seen just now';
  }
  if (diffMinutes < 60) {
    return `Seen ${diffMinutes}m ago`;
  }
  const diffHours = Math.round(diffMinutes / 60);
  if (diffHours < 24) {
    return `Seen ${diffHours}h ago`;
  }
  return `Seen ${new Date(timestamp).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  })}`;
};

const isDeviceOffline = (device: RemoteHeaderDeviceOption): boolean => {
  if (device.enabled === false) {
    return true;
  }
  // A device that answered or streamed just now is online, whatever lastSeen says.
  if (isDeviceLiveReachable(device.deviceId)) {
    return false;
  }
  if (device.isHealthy === false) {
    return true;
  }
  if (device.isHealthy === true || typeof device.lastSeen !== 'string') {
    return false;
  }
  const timestamp = Date.parse(device.lastSeen);
  return Number.isFinite(timestamp) && Date.now() - timestamp > DEVICE_OFFLINE_AFTER_MS;
};

const toDeviceMetaLine = (device: RemoteHeaderDeviceOption): string => {
  if (device.accountSignedOutAt && isDeviceOffline(device)) return `Signed out — sign in on ${device.deviceName}`;
  if (isDeviceOffline(device)) {
    const lastSeen = formatDeviceLastSeen(device.lastSeen);
    return lastSeen ? `Offline • ${lastSeen}` : 'Offline';
  }
  if (isDeviceLiveReachable(device.deviceId)) {
    return 'Connected now';
  }
  if (device.isHealthy === true) {
    return formatDeviceLastSeen(device.lastSeen) || 'Available now';
  }
  return formatDeviceLastSeen(device.lastSeen) || 'Status unknown';
};

const getDeviceIconClasses = (device: RemoteHeaderDeviceOption): string => {
  if (isDeviceOffline(device)) {
    return 'text-slate-400';
  }
  return 'text-sky-300';
};

export function RemoteDeviceSelector({
  devices,
  selectedDeviceId,
  onRefreshDevices,
  onChange,
}: RemoteDeviceSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEscapeToClose(isOpen, () => setIsOpen(false), 1000);

  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (containerRef.current?.contains(target)) {
        return;
      }
      setIsOpen(false);
    };

    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [isOpen]);

  const normalizedDevices = useMemo(
    () =>
      devices.filter(
        (device): device is RemoteHeaderDeviceOption =>
          typeof device.deviceId === 'string' && device.deviceId.trim().length > 0
      ),
    [devices]
  );

  const toDeviceLabel = (device: RemoteHeaderDeviceOption): string =>
    typeof device.deviceName === 'string' && device.deviceName.trim().length > 0
      ? device.deviceName
      : device.deviceId;

  const selectedDevice =
    normalizedDevices.find(device => device.deviceId === selectedDeviceId) ?? normalizedDevices[0];

  const deviceSections = useMemo<DeviceScopeSection[]>(() => {
    const definitions: Array<Pick<DeviceScopeSection, 'key' | 'label'>> = [
      { key: 'demo', label: 'Demo' },
      { key: 'company', label: 'Company' },
      { key: 'organization', label: 'Org' },
      { key: 'team', label: 'Team ID' },
      { key: 'personal', label: 'Personal' },
    ];

    return definitions
      .map(definition => ({
        ...definition,
        options: normalizedDevices.filter(
          device => getDeviceScopeSectionKey(device) === definition.key
        ),
      }))
      .filter(section => section.options.length > 0);
  }, [normalizedDevices]);

  if (!selectedDevice) {
    return null;
  }

  const isSingleton = normalizedDevices.length <= 1;

  return (
    <div ref={containerRef} className="relative w-full max-w-[14rem] shrink-0">
      <button
        type="button"
        onClick={() => {
          if (isSingleton) {
            return;
          }
          const nextOpen = !isOpen;
          setIsOpen(nextOpen);
          if (nextOpen) {
            void onRefreshDevices?.();
          }
        }}
        disabled={isSingleton}
        className="flex w-full items-center gap-2 rounded-[18px] border border-slate-600/30 bg-slate-950/35 px-3 py-2 text-left shadow-[0_18px_38px_-24px_rgba(2,6,23,0.88),inset_0_1px_0_rgba(148,163,184,0.08)] backdrop-blur-[18px] transition hover:border-sky-300/24 hover:bg-slate-900/45 focus:outline-none focus-visible:border-sky-300/35 focus-visible:ring-1 focus-visible:ring-sky-300/20"
        aria-haspopup="dialog"
        aria-expanded={isSingleton ? false : isOpen}
        aria-label="Select computer"
      >
        <DevicePlatformBrandIcon
          platform={selectedDevice.platform}
          className={`h-[18px] w-[18px] shrink-0 ${getDeviceIconClasses(selectedDevice)}`}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[9px] font-semibold uppercase tracking-[0.12em] text-sky-400">
            Computer
          </span>
          <span className="block truncate text-[10px] font-semibold leading-[1.2] text-slate-100">
            {toDeviceLabel(selectedDevice)}
          </span>
        </span>
        {!isSingleton ? (
          <ChevronDown
            size={15}
            className={`shrink-0 text-sky-300 transition ${isOpen ? 'rotate-180' : ''}`}
          />
        ) : null}
      </button>

      {isOpen && !isSingleton ? (
        <div className="absolute right-0 top-[calc(100%+0.6rem)] z-[1000] flex max-h-[min(28rem,calc(100vh-7rem))] w-[23rem] max-w-[min(23rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-[20px] border border-slate-600/30 bg-slate-950/82 p-2 shadow-[0_30px_80px_-28px_rgba(2,6,23,0.88),inset_0_1px_0_rgba(148,163,184,0.08)] backdrop-blur-[24px]">
          <div className="relative px-2 pb-2 pt-1">
            <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400/70">
              Computers
            </div>
            <p className="mt-2 text-[11px] leading-4 text-slate-300/72">
              Choose which computer backs this workspace session.
            </p>
          </div>
          <div className="relative min-h-0 overflow-y-auto overscroll-contain pr-1">
            {deviceSections.map(section => (
              <section key={section.key} className="pb-2 last:pb-0">
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400/70">
                  {section.label}
                </div>
                <div className="space-y-1">
                  {section.options.map(device => {
                    const isSelected = device.deviceId === selectedDevice.deviceId;
                    return (
                      <button
                        key={device.deviceId}
                        type="button"
                        onClick={() => {
                          onChange(device.deviceId);
                          setIsOpen(false);
                        }}
                        className={`flex w-full items-center gap-3 rounded-[14px] border px-3 py-2.5 text-left shadow-[inset_0_1px_0_rgba(148,163,184,0.06)] transition ${
                          isSelected
                            ? 'border-sky-300/24 bg-sky-300/[0.085] shadow-[0_18px_40px_-28px_rgba(125,211,252,0.72),inset_0_1px_0_rgba(125,211,252,0.15)] backdrop-blur-[18px]'
                            : 'border-slate-700/45 bg-slate-900/28 hover:border-slate-500/45 hover:bg-slate-800/40'
                        }`}
                      >
                        <span className="inline-grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-slate-950/45 ring-1 ring-slate-500/20">
                          <DevicePlatformBrandIcon
                            platform={device.platform}
                            className={`h-[18px] w-[18px] ${getDeviceIconClasses(device)}`}
                          />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[9px] font-semibold uppercase tracking-[0.12em] text-sky-200/70">
                            Computer
                          </span>
                          <span className="block truncate text-[12px] font-semibold text-slate-50">
                            {toDeviceLabel(device)}
                          </span>
                          {formatDeviceSpecsLine(device) ? (
                            <span className="block truncate text-[10px] text-slate-200/80">
                              {formatDeviceSpecsLine(device)}
                            </span>
                          ) : null}
                          {formatDeviceHardwareLine(device) ? (
                            <span className="mt-0.5 flex items-center gap-2 text-[10px] text-slate-300/72">
                              {typeof device.specs?.memoryGb === 'number' ? (
                                <span className="inline-flex min-w-0 items-center gap-1 truncate">
                                  <MemoryStick size={12} className="shrink-0 text-sky-300/80" />
                                  <span className="truncate">{device.specs.memoryGb} GB</span>
                                </span>
                              ) : null}
                              {typeof device.specs?.storageGb === 'number' ? (
                                <span className="inline-flex min-w-0 items-center gap-1 truncate">
                                  <HardDrive size={12} className="shrink-0 text-sky-300/80" />
                                  <span
                                    className="truncate"
                                    title={formatDeviceHardwareLine(device) ?? undefined}
                                  >
                                    {typeof device.specs.storageFreeGb === 'number'
                                      ? `${device.specs.storageFreeGb} GB free`
                                      : `${device.specs.storageGb} GB`}
                                  </span>
                                </span>
                              ) : null}
                              {typeof device.specs?.cpuCores === 'number' ? (
                                <span className="inline-flex min-w-0 items-center gap-1 truncate">
                                  <Cpu size={12} className="shrink-0 text-sky-300/80" />
                                  <span className="truncate">{device.specs.cpuCores} cores</span>
                                </span>
                              ) : null}
                            </span>
                          ) : null}
                          <span
                            className={`block truncate text-[11px] ${
                              isDeviceOffline(device) ? 'text-slate-300/75' : 'text-slate-300/70'
                            }`}
                          >
                            {toDeviceMetaLine(device)}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
