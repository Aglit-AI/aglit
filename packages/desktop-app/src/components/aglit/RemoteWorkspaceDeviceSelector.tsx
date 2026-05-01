import type { AglitWorkspace } from '@/components/aglit/aglitWorkspaceModel';
import { SecureImage } from '@/components/shared/SecureMedia';
import { getScopedPackageResourceUrl } from '@/config/api';
import { useEscapeToClose } from '@/hooks/useEscapeToClose';

import { useEffect, useMemo, useRef, useState } from 'react';

import { buildWorkspaceReferenceIconPath } from '@aglit-ai/types';
import { Check, ChevronDown, ChevronRight, MonitorSmartphone, RefreshCw, Wifi } from 'lucide-react';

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
    return rawLogo;
  }
  return getScopedPackageResourceUrl(buildWorkspaceReferenceIconPath(workspaceId), workspaceId);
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

const toFallbackDeviceLabel = (deviceId: string | null | undefined): string => {
  const trimmed = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!trimmed) {
    return 'Device';
  }

  const rawTail = trimmed.split(':').pop()?.trim() || trimmed;
  const normalized = rawTail.replace(/[_-]+/g, ' ').trim();
  if (!normalized) {
    return 'Device';
  }

  return normalized.replace(/\b\w/g, character => character.toUpperCase());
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
  const selectedDeviceHealthClasses = getDeviceHealthClasses(selectedDevice?.isHealthy);
  const selectedWorkspace =
    workspaces.find(workspace => workspace.id === selectedWorkspaceId) ?? workspaces[0];
  const selectedWorkspaceIconSrc = selectedWorkspace
    ? resolveWorkspaceIconSrc(selectedWorkspace)
    : null;

  if (!selectedDevice && !selectedWorkspace) {
    return null;
  }

  const isSingleton = normalizedDevices.length <= 1 && workspaces.length <= 1;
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
        aria-label="Select remote device and workspace"
      >
        <MonitorSmartphone className="h-[16px] w-[16px] shrink-0 text-white" />
        <span className="min-w-0 flex flex-1 items-center gap-1.5 overflow-hidden">
          <span className="min-w-0 flex items-center gap-1.5 overflow-hidden">
            <span
              className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${selectedDeviceHealthClasses.badge} ring-1 ${selectedDeviceHealthClasses.ring}`}
            >
              <Wifi className={`h-3.5 w-3.5 ${selectedDeviceHealthClasses.icon}`} />
            </span>
            <span className="truncate text-[11px] font-semibold text-sky-400">
              {selectedDeviceLabel}
            </span>
          </span>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          <span className="min-w-0 flex items-center gap-1.5 overflow-hidden">
            {selectedWorkspaceIconSrc ? (
              <SecureImage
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
        </span>
        {!isSingleton ? (
          <ChevronDown
            size={15}
            className={`shrink-0 text-sky-300 transition ${isOpen ? 'rotate-180' : ''}`}
          />
        ) : null}
      </button>

      {isOpen && !isSingleton ? (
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
                  1. Device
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
                  2. Workspace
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
                          className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${healthClasses.badge} ring-1 ${healthClasses.ring}`}
                        >
                          <Wifi className={`h-4 w-4 ${healthClasses.icon}`} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[10px] font-semibold uppercase tracking-[0.16em] text-sky-200/70">
                            Device
                          </span>
                          <span className="block truncate text-[13px] font-semibold text-slate-50">
                            {device.deviceName}
                          </span>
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
                              <SecureImage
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
