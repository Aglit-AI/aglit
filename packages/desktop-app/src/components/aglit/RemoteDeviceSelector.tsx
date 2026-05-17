import { useEscapeToClose } from '@/hooks/useEscapeToClose';

import { useEffect, useMemo, useRef, useState } from 'react';

import { Apple, ChevronDown, LaptopMinimal, Monitor, MonitorSmartphone } from 'lucide-react';

export interface RemoteHeaderDeviceOption {
  deviceId: string;
  deviceName: string;
  platform?: 'mac' | 'win' | 'linux';
  registrationType?: 'personal' | 'shared' | 'managed';
  shared?: boolean;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  tags?: string[];
  specs?: {
    architecture?: string;
    osVersion?: string;
    cpuModel?: string;
    cpuCores?: number;
    memoryGb?: number;
    storageGb?: number;
  };
  isHealthy?: boolean;
  lastSeen?: string;
}

interface RemoteDeviceSelectorProps {
  devices: readonly RemoteHeaderDeviceOption[];
  selectedDeviceId: string;
  onChange: (deviceId: string) => void;
}

type DeviceScopeSectionKey = 'company' | 'organization' | 'team' | 'personal';

type DeviceScopeSection = {
  key: DeviceScopeSectionKey;
  label: string;
  options: readonly RemoteHeaderDeviceOption[];
};

const getDeviceScopeSectionKey = (device: RemoteHeaderDeviceOption): DeviceScopeSectionKey => {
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

const DevicePlatformIcon = ({
  platform,
  className,
}: {
  platform?: 'mac' | 'win' | 'linux';
  className?: string;
}) => {
  if (platform === 'mac') {
    return <Apple className={className} aria-hidden="true" />;
  }
  if (platform === 'win') {
    return <Monitor className={className} aria-hidden="true" />;
  }
  if (platform === 'linux') {
    return <LaptopMinimal className={className} aria-hidden="true" />;
  }
  return <MonitorSmartphone className={className} aria-hidden="true" />;
};

export function RemoteDeviceSelector({
  devices,
  selectedDeviceId,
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
          setIsOpen(current => !current);
        }}
        disabled={isSingleton}
        className="flex w-full items-center gap-2 rounded-[20px] border border-white/10 bg-[linear-gradient(135deg,rgba(15,23,42,0.28),rgba(15,23,42,0.16))] px-3 py-2 text-left shadow-[0_18px_38px_-24px_rgba(2,6,23,0.88),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-[18px] transition hover:border-white/16 hover:bg-[linear-gradient(135deg,rgba(15,23,42,0.34),rgba(15,23,42,0.22))] focus:outline-none focus-visible:border-sky-300/30 focus-visible:ring-1 focus-visible:ring-sky-300/20"
        aria-haspopup="dialog"
        aria-expanded={isSingleton ? false : isOpen}
        aria-label="Select computer"
      >
        <DevicePlatformIcon
          platform={selectedDevice.platform}
          className="h-[18px] w-[18px] shrink-0 text-white"
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[10px] font-semibold uppercase tracking-[0.16em] text-sky-400">
            Computer
          </span>
          <span className="block truncate text-[11px] font-semibold leading-[1.2] text-slate-100">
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
        <div className="absolute right-0 top-[calc(100%+0.6rem)] z-[1000] w-[19rem] max-w-[min(19rem,calc(100vw-2rem))] overflow-hidden rounded-[24px] border border-white/10 bg-[linear-gradient(180deg,rgba(15,23,42,0.64),rgba(2,6,23,0.76))] p-2 shadow-[0_30px_80px_-28px_rgba(2,6,23,0.88),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-[24px]">
          <div className="pointer-events-none absolute inset-x-4 top-0 h-16 rounded-full bg-[radial-gradient(circle_at_top,rgba(125,211,252,0.16),transparent_68%)]" />
          <div className="relative px-2 pb-2 pt-1">
            <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400/70">
              Computers
            </div>
            <p className="mt-2 text-[11px] leading-4 text-slate-300/72">
              Choose which computer backs this workspace session.
            </p>
          </div>
          <div className="relative max-h-[24rem] overflow-y-auto pr-1">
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
                        className={`flex w-full items-center gap-3 rounded-[18px] border px-3 py-2.5 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] transition ${
                          isSelected
                            ? 'border-white/14 bg-[linear-gradient(135deg,rgba(255,255,255,0.14),rgba(125,211,252,0.12),rgba(15,23,42,0.26))] shadow-[0_18px_40px_-28px_rgba(125,211,252,0.72),inset_0_1px_0_rgba(255,255,255,0.16),inset_0_0_0_1px_rgba(255,255,255,0.05)] backdrop-blur-[18px]'
                            : 'border-white/[0.05] bg-white/[0.035] hover:border-white/10 hover:bg-white/[0.06]'
                        }`}
                      >
                        <DevicePlatformIcon
                          platform={device.platform}
                          className="h-5 w-5 shrink-0 text-slate-100"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[10px] font-semibold uppercase tracking-[0.16em] text-sky-200/70">
                            Computer
                          </span>
                          <span className="block truncate text-[13px] font-semibold text-slate-50">
                            {toDeviceLabel(device)}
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
