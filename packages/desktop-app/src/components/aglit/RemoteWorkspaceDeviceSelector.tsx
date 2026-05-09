import type { AglitWorkspace } from '@/components/aglit/aglitWorkspaceModel';
import {
  getDesktopLocalPackageResourceUrl,
  getScopedPackageResourceUrl,
  resolveWorkspaceBrandingUrl,
} from '@/config/api';
import { getRemoteRuntime } from '@/config/remote-runtime';
import { useEscapeToClose } from '@/hooks/useEscapeToClose';

import { useEffect, useMemo, useRef, useState } from 'react';

import { buildWorkspaceReferenceIconPath } from '@aglit-ai/types';
import {
  Check,
  ChevronDown,
  ChevronRight,
  HardDrive,
  MemoryStick,
  MonitorSmartphone,
  RefreshCw,
} from 'lucide-react';

import type { RemoteHeaderDeviceOption } from './RemoteDeviceSelector';

interface RemoteWorkspaceDeviceSelectorProps {
  devices: readonly RemoteHeaderDeviceOption[];
  selectedDeviceId: string;
  onSelectDevice: (deviceId: string) => void;
  workspaces: readonly AglitWorkspace[];
  selectedWorkspaceId: string;
  onSelectWorkspace: (workspaceId: string) => void;
  onRefresh?: () => Promise<void> | void;
  refreshing?: boolean;
}

type WorkspaceSectionKey = 'team' | 'organization' | 'company';

type WorkspaceSection = {
  key: WorkspaceSectionKey;
  label: string;
  options: readonly AglitWorkspace[];
};

const isDefaultScopePlaceholder = (value: string | undefined): boolean => {
  const normalized = value?.trim().toLowerCase() || '';
  return (
    normalized === 'default' ||
    normalized === 'default team' ||
    normalized === 'default org' ||
    normalized === 'default organization' ||
    normalized === 'default-team' ||
    normalized === 'default-org' ||
    normalized === 'default-organization'
  );
};

const toMeaningfulScopePart = (...values: Array<string | undefined>): string | null => {
  for (const value of values) {
    const normalized = value?.trim();
    if (normalized && !isDefaultScopePlaceholder(normalized)) {
      return normalized;
    }
  }
  return null;
};

const toPrimaryWorkspaceName = (workspace: AglitWorkspace): string => workspace.label;

const toWorkspaceScopeLine = (workspace: AglitWorkspace): string | null => {
  const scopeParts: string[] = [];
  const companyLabel = toMeaningfulScopePart(workspace.companyName, workspace.companyId);
  const organizationLabel = toMeaningfulScopePart(
    workspace.organizationName,
    workspace.organizationId
  );
  const teamLabel = toMeaningfulScopePart(workspace.teamName, workspace.teamId);

  if (companyLabel) {
    scopeParts.push(companyLabel);
  }
  if (organizationLabel) {
    scopeParts.push(organizationLabel);
  }
  if (teamLabel) {
    scopeParts.push(teamLabel);
  }

  const normalizedScopeParts = scopeParts.filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0
  );

  if (normalizedScopeParts.length === 0) {
    return null;
  }

  const scopeLine = normalizedScopeParts.join(' > ');
  return scopeLine !== toPrimaryWorkspaceName(workspace) ? scopeLine : null;
};

const getWorkspaceScopeFallback = (workspace: AglitWorkspace): string =>
  toMeaningfulScopePart(
    workspace.companyName,
    workspace.companyId,
    workspace.organizationName,
    workspace.organizationId,
    workspace.slug
  ) || 'Managed workspace';

const getWorkspaceSectionKey = (workspace: AglitWorkspace): WorkspaceSectionKey => {
  if (workspace.teamName || workspace.teamId || workspace.scopeType === 'team') {
    return 'team';
  }
  if (
    workspace.organizationName ||
    workspace.organizationId ||
    workspace.scopeType === 'organization'
  ) {
    return 'organization';
  }
  return 'company';
};

const resolveWorkspaceIconSrc = (workspace: AglitWorkspace): string | null => {
  if (workspace.kind !== 'reference') {
    return null;
  }
  const rawLogo = workspace.companyLogoUrl?.trim() || '';
  const workspaceId = workspace.workspaceId?.trim() || '';
  if (!rawLogo || !workspaceId) {
    return null;
  }
  if (
    /^https?:\/\//i.test(rawLogo) ||
    rawLogo.startsWith('/') ||
    rawLogo.startsWith('./') ||
    rawLogo.startsWith('../')
  ) {
    return rawLogo.startsWith('/') ? resolveWorkspaceBrandingUrl(rawLogo, workspaceId) : rawLogo;
  }
  return getRemoteRuntime().enabled
    ? getScopedPackageResourceUrl(buildWorkspaceReferenceIconPath(workspaceId), workspaceId)
    : getDesktopLocalPackageResourceUrl(buildWorkspaceReferenceIconPath(workspaceId));
};

const DefaultWorkspaceIcon = ({ className }: { className: string }) => (
  <span
    aria-hidden="true"
    className={className}
    style={{
      WebkitMaskImage: 'url(/logo-icon.png)',
      maskImage: 'url(/logo-icon.png)',
      WebkitMaskRepeat: 'no-repeat',
      maskRepeat: 'no-repeat',
      WebkitMaskPosition: 'center',
      maskPosition: 'center',
      WebkitMaskSize: 'contain',
      maskSize: 'contain',
    }}
  />
);

const toFallbackDeviceLabel = (deviceId?: string): string => {
  const normalized = deviceId?.trim();
  return normalized && normalized.length > 0 ? normalized : '';
};

const formatDeviceLastSeen = (value: string | undefined): string | null => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    return null;
  }
  const date = new Date(timestamp);
  const now = Date.now();
  const diffMinutes = Math.max(0, Math.round((now - timestamp) / 60000));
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
  return `Seen ${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
};

const toDeviceMetaLine = (device: RemoteHeaderDeviceOption): string => {
  if (device.isHealthy === true) {
    return formatDeviceLastSeen(device.lastSeen) || 'Available now';
  }
  if (device.isHealthy === false) {
    return formatDeviceLastSeen(device.lastSeen) || 'Offline';
  }
  return formatDeviceLastSeen(device.lastSeen) || 'Status unknown';
};

const formatDeviceSpecsLine = (device: RemoteHeaderDeviceOption): string | null => {
  const parts: string[] = [];
  const osLabel =
    device.platform === 'mac' ? 'macOS' : device.platform === 'win' ? 'Windows' : 'Linux';
  const osVersion = device.specs?.osVersion?.trim();
  if (device.platform) {
    parts.push(osVersion ? `${osLabel} ${osVersion}` : osLabel);
  }
  return parts.length > 0 ? parts.join(' • ') : null;
};

const formatDeviceHardwareLine = (device: RemoteHeaderDeviceOption): string | null => {
  const parts: string[] = [];
  if (typeof device.specs?.memoryGb === 'number' && device.specs.memoryGb > 0) {
    parts.push(`${device.specs.memoryGb} GB RAM`);
  }
  if (typeof device.specs?.storageGb === 'number' && device.specs.storageGb > 0) {
    parts.push(`${device.specs.storageGb} GB storage`);
  }
  return parts.length > 0 ? parts.join(' • ') : null;
};

const DevicePlatformIcon = ({
  platform,
  className,
}: {
  platform?: 'mac' | 'win' | 'linux';
  className?: string;
}) => {
  if (platform === 'mac') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="currentColor">
        <path d="M15.7 3.2c.1 1-.3 2.1-.9 2.8-.7.8-1.8 1.4-2.8 1.3-.1-1 .3-2 .9-2.7.7-.8 1.9-1.4 2.8-1.4ZM18.7 16.7c-.5 1.1-.8 1.6-1.4 2.6-.8 1.3-2 2.9-3.4 2.9-1.2 0-1.5-.8-3.1-.8-1.6 0-1.9.8-3.1.8-1.4 0-2.5-1.4-3.4-2.7-2.3-3.5-2.6-7.6-1.1-9.9 1.1-1.7 2.9-2.7 4.6-2.7 1.3 0 2.1.9 3.1.9.9 0 1.5-.9 3.1-.9 1.5 0 3.1.8 4.3 2.3-3.8 2.1-3.2 7.5.4 9.5Z" />
      </svg>
    );
  }
  if (platform === 'win') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="currentColor">
        <path d="M3 5.2 10.8 4v7.5H3V5.2Zm8.9-1.3L21 2.5v9h-9.1V3.9ZM3 12.5h7.8V20L3 18.8v-6.3Zm8.9 0H21v9l-9.1-1.4v-7.6Z" />
      </svg>
    );
  }
  return <MonitorSmartphone className={className} aria-hidden="true" />;
};

const getDeviceHealthClasses = (
  isHealthy: boolean | undefined
): {
  icon: string;
  badge: string;
  ring: string;
} => {
  if (isHealthy === true) {
    return {
      icon: 'text-emerald-300',
      badge: 'bg-emerald-400/14 text-emerald-200',
      ring: 'ring-emerald-300/25',
    };
  }
  if (isHealthy === false) {
    return {
      icon: 'text-rose-300/90',
      badge: 'bg-rose-400/12 text-rose-200/90',
      ring: 'ring-rose-300/15',
    };
  }
  return {
    icon: 'text-slate-300/80',
    badge: 'bg-slate-400/12 text-slate-200/90',
    ring: 'ring-white/10',
  };
};

export function RemoteWorkspaceDeviceSelector({
  devices,
  selectedDeviceId,
  onSelectDevice,
  workspaces,
  selectedWorkspaceId,
  onSelectWorkspace,
  onRefresh,
  refreshing = false,
}: RemoteWorkspaceDeviceSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [activePanel, setActivePanel] = useState<'device' | 'workspace'>('device');
  const [deviceStepCompleted, setDeviceStepCompleted] = useState(false);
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
          typeof device.deviceId === 'string' &&
          device.deviceId.trim().length > 0 &&
          typeof device.deviceName === 'string' &&
          device.deviceName.trim().length > 0
      ),
    [devices]
  );

  const sections = useMemo<WorkspaceSection[]>(() => {
    const definitions: Array<Pick<WorkspaceSection, 'key' | 'label'>> = [
      { key: 'team', label: 'Team' },
      { key: 'organization', label: 'Organization' },
      { key: 'company', label: 'Company' },
    ];

    return definitions
      .map(definition => ({
        ...definition,
        options: workspaces.filter(
          workspace => getWorkspaceSectionKey(workspace) === definition.key
        ),
      }))
      .filter(section => section.options.length > 0);
  }, [workspaces]);

  const selectedDevice =
    normalizedDevices.find(device => device.deviceId === selectedDeviceId) ?? normalizedDevices[0];
  const selectedDeviceLabel = selectedDevice?.deviceName ?? toFallbackDeviceLabel(selectedDeviceId);
  const selectedWorkspace =
    workspaces.find(workspace => workspace.id === selectedWorkspaceId) ?? workspaces[0];
  const selectedWorkspaceIconSrc = selectedWorkspace
    ? resolveWorkspaceIconSrc(selectedWorkspace)
    : null;
  if (!selectedDevice && !selectedWorkspace) {
    return null;
  }

  const shouldRequireDeviceStep = normalizedDevices.length > 1;

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const nextDeviceStepCompleted = !shouldRequireDeviceStep;
    setDeviceStepCompleted(nextDeviceStepCompleted);
    setActivePanel(nextDeviceStepCompleted ? 'workspace' : 'device');
  }, [isOpen, shouldRequireDeviceStep]);

  return (
    <div ref={containerRef} className="relative w-full max-w-[18rem] shrink-0">
      <div className="flex w-full items-center gap-2 rounded-[20px] border border-white/10 bg-[linear-gradient(135deg,rgba(15,23,42,0.28),rgba(15,23,42,0.16))] px-3 py-2 text-left shadow-[0_18px_38px_-24px_rgba(2,6,23,0.88),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-[18px] transition hover:border-white/16 hover:bg-[linear-gradient(135deg,rgba(15,23,42,0.34),rgba(15,23,42,0.22))]">
        <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/[0.06] p-1.5 ring-1 ring-white/10">
          <DevicePlatformIcon
            platform={selectedDevice?.platform}
            className="h-[15px] w-[15px] text-white"
          />
        </span>
        <div className="min-w-0 flex flex-1 items-center gap-1.5 overflow-hidden">
          <button
            type="button"
            onClick={() => {
              setIsOpen(current => !current);
            }}
            className="min-w-0 flex flex-1 items-center gap-1.5 overflow-hidden rounded-[14px] focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-300/20"
            aria-haspopup="dialog"
            aria-expanded={isOpen}
            aria-label="Select remote device and workspace"
          >
            <span className="truncate text-[11px] font-semibold text-sky-400">
              {selectedDeviceLabel}
            </span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
            <span className="min-w-0 flex items-center gap-1.5 overflow-hidden">
              {selectedWorkspaceIconSrc ? (
                <img
                  src={selectedWorkspaceIconSrc}
                  alt=""
                  className="h-[16px] w-[16px] shrink-0 rounded object-contain"
                />
              ) : (
                <DefaultWorkspaceIcon className="h-[16px] w-[16px] shrink-0 bg-white" />
              )}
              <span className="truncate text-[11px] font-semibold text-slate-100">
                {selectedWorkspace ? toPrimaryWorkspaceName(selectedWorkspace) : 'Workspace'}
              </span>
            </span>
            <ChevronDown
              size={15}
              className={`shrink-0 text-sky-300 transition ${isOpen ? 'rotate-180' : ''}`}
            />
          </button>
        </div>
      </div>

      {isOpen ? (
        <div className="absolute right-0 top-[calc(100%+0.6rem)] z-[1000] w-[22rem] max-w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-[24px] border border-white/10 bg-[linear-gradient(180deg,rgba(15,23,42,0.64),rgba(2,6,23,0.76))] p-2 shadow-[0_30px_80px_-28px_rgba(2,6,23,0.88),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-[24px]">
          <div className="pointer-events-none absolute inset-x-4 top-0 h-16 rounded-full bg-[radial-gradient(circle_at_top,rgba(125,211,252,0.16),transparent_68%)]" />
          <div className="relative px-2 pb-2 pt-1">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400/70">
                <button
                  type="button"
                  onClick={() => setActivePanel('device')}
                  className={`rounded-full px-2 py-1 transition ${
                    activePanel === 'device'
                      ? 'bg-white/10 text-sky-200'
                      : 'text-slate-400/70 hover:text-slate-200'
                  }`}
                >
                  Device
                </button>
                <ChevronRight size={12} className="text-slate-500" />
                <button
                  type="button"
                  onClick={() => {
                    if (!deviceStepCompleted) {
                      return;
                    }
                    setActivePanel('workspace');
                  }}
                  disabled={!deviceStepCompleted}
                  className={`rounded-full px-2 py-1 transition ${
                    activePanel === 'workspace'
                      ? 'bg-white/10 text-sky-200'
                      : deviceStepCompleted
                        ? 'text-slate-400/70 hover:text-slate-200'
                        : 'cursor-not-allowed text-slate-500/60'
                  }`}
                >
                  Workspace
                </button>
              </div>
              {onRefresh ? (
                <button
                  type="button"
                  onClick={() => {
                    void onRefresh();
                  }}
                  disabled={refreshing}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.06] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-sky-200/90 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] transition hover:border-white/16 hover:bg-white/[0.09] hover:text-white disabled:cursor-wait disabled:opacity-70"
                  aria-label="Refresh remote workspaces"
                >
                  <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
                  Refresh
                </button>
              ) : null}
            </div>
            <p className="mt-2 text-[11px] leading-4 text-slate-300/72">
              {activePanel === 'device'
                ? 'Choose the device for this remote session first.'
                : 'Choose the workspace for the selected device.'}
            </p>
          </div>
          <div className="relative max-h-[26rem] overflow-y-auto pr-1">
            {activePanel === 'device' && normalizedDevices.length > 0 ? (
              <section className="pb-2">
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400/70">
                  Devices
                </div>
                <div className="space-y-1">
                  {normalizedDevices.map(device => {
                    const isSelected = device.deviceId === selectedDevice?.deviceId;
                    const healthClasses = getDeviceHealthClasses(device.isHealthy);
                    return (
                      <button
                        key={device.deviceId}
                        type="button"
                        onClick={() => {
                          onSelectDevice(device.deviceId);
                          setDeviceStepCompleted(true);
                          if (workspaces.length > 0) {
                            setActivePanel('workspace');
                            return;
                          }
                          setIsOpen(false);
                        }}
                        className={`flex w-full items-center gap-3 rounded-[18px] border px-3 py-2.5 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] transition ${
                          isSelected
                            ? 'border-sky-300/22 bg-[linear-gradient(135deg,rgba(56,189,248,0.14),rgba(59,130,246,0.1),rgba(15,23,42,0.24))] shadow-[0_12px_28px_-24px_rgba(56,189,248,0.7),inset_0_1px_0_rgba(255,255,255,0.08)]'
                            : 'border-white/[0.05] bg-white/[0.035] hover:border-white/10 hover:bg-white/[0.06]'
                        }`}
                      >
                        <span
                          className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full p-2 ${healthClasses.badge} ring-1 ${healthClasses.ring}`}
                        >
                          <DevicePlatformIcon
                            platform={device.platform}
                            className="h-[18px] w-[18px] text-slate-100"
                          />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center justify-between gap-2">
                            <span className="truncate text-[13px] font-semibold text-slate-50">
                              {device.deviceName}
                            </span>
                            <span
                              aria-hidden="true"
                              className={`h-2.5 w-2.5 shrink-0 rounded-full ${healthClasses.icon.replace('text-', 'bg-')}`}
                            />
                          </span>
                          {formatDeviceSpecsLine(device) ? (
                            <span className="mt-0.5 block truncate text-[11px] text-slate-200/80">
                              {formatDeviceSpecsLine(device)}
                            </span>
                          ) : null}
                          {formatDeviceHardwareLine(device) ? (
                            <span className="mt-0.5 flex items-center gap-3 text-[11px] text-slate-300/72">
                              {typeof device.specs?.memoryGb === 'number' ? (
                                <span className="inline-flex min-w-0 items-center gap-1 truncate">
                                  <MemoryStick size={12} className="shrink-0 text-sky-300/80" />
                                  <span className="truncate">{device.specs.memoryGb} GB</span>
                                </span>
                              ) : null}
                              {typeof device.specs?.storageGb === 'number' ? (
                                <span className="inline-flex min-w-0 items-center gap-1 truncate">
                                  <HardDrive size={12} className="shrink-0 text-sky-300/80" />
                                  <span className="truncate">{device.specs.storageGb} GB</span>
                                </span>
                              ) : null}
                            </span>
                          ) : null}
                          <span className="block truncate text-[11px] text-slate-300/72">
                            {toDeviceMetaLine(device)}
                          </span>
                        </span>
                        {isSelected ? <Check size={16} className="shrink-0 text-sky-200" /> : null}
                      </button>
                    );
                  })}
                </div>
              </section>
            ) : null}
            {activePanel === 'workspace'
              ? sections.map(section => (
                  <section key={section.key} className="pb-2 last:pb-0">
                    <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400/70">
                      {section.label} Workspaces
                    </div>
                    <div className="space-y-1">
                      {section.options.map(workspace => {
                        const isSelected = workspace.id === selectedWorkspace?.id;
                        const workspaceIconSrc = resolveWorkspaceIconSrc(workspace);
                        return (
                          <button
                            key={`${workspace.kind}-${workspace.id}`}
                            type="button"
                            onClick={() => {
                              onSelectWorkspace(workspace.id);
                              setIsOpen(false);
                            }}
                            className={`flex w-full items-center gap-3 rounded-[18px] border px-3 py-2.5 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] transition ${
                              isSelected
                                ? 'border-sky-300/22 bg-[linear-gradient(135deg,rgba(56,189,248,0.14),rgba(59,130,246,0.1),rgba(15,23,42,0.24))] shadow-[0_12px_28px_-24px_rgba(56,189,248,0.7),inset_0_1px_0_rgba(255,255,255,0.08)]'
                                : 'border-white/[0.05] bg-white/[0.035] hover:border-white/10 hover:bg-white/[0.06]'
                            }`}
                          >
                            {workspaceIconSrc ? (
                              <img
                                src={workspaceIconSrc}
                                alt=""
                                className="h-5 w-5 shrink-0 rounded object-contain"
                              />
                            ) : (
                              <DefaultWorkspaceIcon className="h-5 w-5 shrink-0 bg-white" />
                            )}
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[10px] font-semibold uppercase tracking-[0.16em] text-sky-200/70">
                                {toWorkspaceScopeLine(workspace) ??
                                  getWorkspaceScopeFallback(workspace)}
                              </span>
                              <span className="block truncate text-[13px] font-semibold text-slate-50">
                                {toPrimaryWorkspaceName(workspace)}
                              </span>
                            </span>
                            {isSelected ? (
                              <Check size={16} className="shrink-0 text-sky-200" />
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </section>
                ))
              : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
