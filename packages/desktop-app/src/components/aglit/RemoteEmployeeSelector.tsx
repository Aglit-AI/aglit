import { type AglitWorkspace, isDefaultWorkspace } from '@/components/aglit/aglitWorkspaceModel';
import { buildRemoteAccessViewPath } from '@/config/api';
import { useEscapeToClose } from '@/hooks/useEscapeToClose';

import { type MouseEvent, memo, useEffect, useMemo, useRef, useState } from 'react';

import {
  ChevronDown,
  ChevronRight,
  Mail,
  MonitorSmartphone,
  RefreshCw,
  Settings,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';

import { DesktopPlatformIcon } from '../chat/shared/DesktopPlatformIcon';
import {
  EmployeeStreamThumbnail,
  appendDevicePreviewVersionParam,
  normalizeDevicePreviewSrc,
} from './EmployeeStreamThumbnail';
import type { RemoteHeaderDeviceOption } from './RemoteDeviceSelector';
import {
  canDeleteDevice,
  formatDeviceTypeLine,
  getDeviceEmployeeAgentId,
  getDeviceEmployeeEmail,
  getDeviceTooltip,
  getManagedWorkspaceEntry,
  isDeviceLatestFramePreviewSrc,
  isManagedWorkspaceDevice,
  isWorkspaceCompatibleWithDevice,
  mergeCanonicalDeviceOptions,
  toEmailLocalPart,
  toEmployeeNameFromDevice,
  toFallbackDeviceLabel,
  toPrimaryWorkspaceName,
  toWorkspaceEmployeeName,
} from './RemoteEmployeeSelector.model';

interface RemoteEmployeeSelectorProps {
  devices: readonly RemoteHeaderDeviceOption[];
  selectedDeviceId: string;
  onRefreshDevices?: () => Promise<void> | void;
  onSelectDevice: (deviceId: string) => void;
  onDeleteDevice?: (deviceId: string) => void | Promise<void>;
  workspaces: readonly AglitWorkspace[];
  onRefresh?: () => Promise<void> | void;
  refreshing?: boolean;
  workspaceDeviceLabels?: Record<string, string>;
  workspaceDeviceDescriptions?: Record<string, string>;
  workspaceDeviceEmails?: Record<string, string>;
  devicePreviewSrcs?: Record<string, string>;
  deferOpenUntilOptionsReady?: boolean;
  selectionPending?: boolean;
  onOpenAgentSettings?: (target: {
    agentId: string;
    agentName: string;
    workspace: AglitWorkspace;
    device?: RemoteHeaderDeviceOption;
  }) => void;
}

type PendingEmployeeSelection = {
  deviceId: string;
  label: string;
};

export { toEmployeeNameFromDevice } from './RemoteEmployeeSelector.model';

const EMPLOYEE_SELECTION_PENDING_TIMEOUT_MS = 6000;

const DevicePlatformBrandIcon = ({
  platform,
  className,
}: {
  platform?: 'mac' | 'win' | 'linux';
  className?: string;
}) => {
  if (platform === 'mac') {
    return <DesktopPlatformIcon platform="apple" className={className} />;
  }
  if (platform === 'win') {
    return <DesktopPlatformIcon platform="windows" className={className} />;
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

const getEmployeeOptionHref = (deviceId: string): string => {
  const currentPath =
    typeof window !== 'undefined' && typeof window.location?.pathname === 'string'
      ? window.location.pathname
      : '';
  return buildRemoteAccessViewPath(deviceId, {
    page: currentPath.includes('/tasks') ? 'tasks' : 'new-chat',
  });
};

const shouldHandleEmployeeOptionClickInApp = (event: MouseEvent<HTMLAnchorElement>): boolean => {
  if (event.defaultPrevented || event.button !== 0) {
    return false;
  }
  return !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
};

export const RemoteEmployeeSelector = memo(function RemoteEmployeeSelector({
  devices,
  selectedDeviceId,
  onRefreshDevices,
  onSelectDevice,
  onDeleteDevice,
  workspaces,
  onRefresh,
  workspaceDeviceLabels,
  workspaceDeviceDescriptions,
  workspaceDeviceEmails,
  devicePreviewSrcs,
  deferOpenUntilOptionsReady = false,
  selectionPending = false,
  onOpenAgentSettings,
}: RemoteEmployeeSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [newHireDialogOpen, setNewHireDialogOpen] = useState(false);
  const [openingSelectorRefresh, setOpeningSelectorRefresh] = useState(false);
  const [pendingOpen, setPendingOpen] = useState(false);
  const [openingSelectedLabel, setOpeningSelectedLabel] = useState<string | null>(null);
  const [pendingEmployeeSelection, setPendingEmployeeSelection] =
    useState<PendingEmployeeSelection | null>(null);
  const [failedDevicePreviewKeys, setFailedDevicePreviewKeys] = useState<Set<string>>(
    () => new Set()
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pendingOpenFallbackTimerRef = useRef<number | null>(null);
  const pendingEmployeeSelectionTimerRef = useRef<number | null>(null);
  const selectorRefreshInFlightRef = useRef(false);
  const selectorRefreshQueuedRef = useRef(false);
  const [selectorRefreshing, setSelectorRefreshing] = useState(false);

  useEscapeToClose(isOpen, () => setIsOpen(false), 1000);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    setFailedDevicePreviewKeys(current => (current.size === 0 ? current : new Set()));
  }, [isOpen]);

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

  useEffect(() => {
    return () => {
      if (pendingOpenFallbackTimerRef.current !== null) {
        window.clearTimeout(pendingOpenFallbackTimerRef.current);
      }
      if (pendingEmployeeSelectionTimerRef.current !== null) {
        window.clearTimeout(pendingEmployeeSelectionTimerRef.current);
      }
    };
  }, []);

  const normalizedDevices = useMemo(() => mergeCanonicalDeviceOptions(devices), [devices]);

  const selectedDevice =
    normalizedDevices.find(device => device.deviceId === selectedDeviceId) ??
    (!selectedDeviceId ? normalizedDevices[0] : undefined);
  const selectedDeviceNameLoading = Boolean(selectedDeviceId && !selectedDevice);
  const compatibleWorkspaces = useMemo(
    () =>
      workspaces.filter(workspace => isWorkspaceCompatibleWithDevice(workspace, selectedDevice)),
    [selectedDevice, workspaces]
  );

  const toDeviceLabel = (device: RemoteHeaderDeviceOption): string =>
    typeof device.deviceName === 'string' && device.deviceName.trim().length > 0
      ? device.deviceName
      : toFallbackDeviceLabel(device.deviceId);
  const selectedDeviceLabel = selectedDevice ? toDeviceLabel(selectedDevice) : 'Loading computer';
  const selectedWorkspace = compatibleWorkspaces[0] ?? workspaces[0];
  const flattenedWorkspaceOptions = useMemo(() => {
    const options: Array<{
      workspace: AglitWorkspace;
      workspaceChoices: AglitWorkspace[];
      device: RemoteHeaderDeviceOption;
      label: string;
      agentId: string;
      description: string;
      email: string;
    }> = [];
    const defaultWorkspace = workspaces.find(workspace => isDefaultWorkspace(workspace));
    const getOptionWorkspaces = (device: RemoteHeaderDeviceOption): AglitWorkspace[] => {
      const compatibleWorkspaces = workspaces.filter(workspace =>
        isWorkspaceCompatibleWithDevice(workspace, device)
      );
      const isEnterpriseDevice = isManagedWorkspaceDevice(device);
      return isEnterpriseDevice && compatibleWorkspaces.length > 0
        ? compatibleWorkspaces.filter(workspace => !isDefaultWorkspace(workspace))
        : [defaultWorkspace ?? compatibleWorkspaces[0]].filter(
            (workspace): workspace is AglitWorkspace => Boolean(workspace)
          );
    };
    const workspaceOptionDeviceCounts = new Map<string, number>();
    normalizedDevices.forEach(device => {
      getOptionWorkspaces(device).forEach(workspace => {
        workspaceOptionDeviceCounts.set(
          workspace.id,
          (workspaceOptionDeviceCounts.get(workspace.id) ?? 0) + 1
        );
      });
    });
    normalizedDevices.forEach(device => {
      const isEnterpriseDevice = isManagedWorkspaceDevice(device);
      const optionWorkspaces = getOptionWorkspaces(device);
      const workspace = optionWorkspaces[0];
      if (workspace) {
        const managedWorkspace = getManagedWorkspaceEntry(device, workspace);
        const employeeName = toEmployeeNameFromDevice(device);
        const hasMultipleDevicesForWorkspace =
          (workspaceOptionDeviceCounts.get(workspace.id) ?? 0) > 1;
        const workspaceLabel =
          managedWorkspace?.primaryAssistantName?.trim() ||
          workspace.primaryAssistantName?.trim() ||
          workspaceDeviceLabels?.[workspace.id]?.trim() ||
          toPrimaryWorkspaceName(workspace);
        const preferredEmailLocalPart = isEnterpriseDevice
          ? toEmailLocalPart(hasMultipleDevicesForWorkspace ? employeeName : workspaceLabel)
          : toEmailLocalPart(employeeName);
        options.push({
          workspace,
          workspaceChoices: [workspace],
          device,
          label: employeeName,
          agentId:
            getDeviceEmployeeAgentId(device, preferredEmailLocalPart) ||
            managedWorkspace?.primaryAssistantAgentId?.trim() ||
            workspace.primaryAssistantAgentId,
          description:
            managedWorkspace?.primaryAssistantShortDescription?.trim() ||
            workspaceDeviceDescriptions?.[workspace.id]?.trim() ||
            (isEnterpriseDevice ? workspace.primaryAssistantShortDescription?.trim() : '') ||
            '',
          email:
            getDeviceEmployeeEmail(device, preferredEmailLocalPart) ||
            workspaceDeviceEmails?.[workspace.id]?.trim() ||
            '',
        });
      }
    });
    return options.sort((left, right) =>
      left.label.localeCompare(right.label, undefined, {
        sensitivity: 'base',
        numeric: true,
      })
    );
  }, [
    normalizedDevices,
    selectedDeviceId,
    workspaceDeviceDescriptions,
    workspaceDeviceEmails,
    workspaceDeviceLabels,
    workspaces,
  ]);
  const lastNonEmptyFlattenedWorkspaceOptionsRef = useRef(flattenedWorkspaceOptions);
  useEffect(() => {
    const previousOptions = lastNonEmptyFlattenedWorkspaceOptionsRef.current;
    const shouldKeepPreviousOpenOptions =
      isOpen &&
      selectorRefreshing &&
      previousOptions.length > 0 &&
      flattenedWorkspaceOptions.length < previousOptions.length;
    if (!shouldKeepPreviousOpenOptions) {
      lastNonEmptyFlattenedWorkspaceOptionsRef.current = flattenedWorkspaceOptions;
    }
  }, [flattenedWorkspaceOptions, isOpen, selectorRefreshing]);
  const visibleFlattenedWorkspaceOptions =
    isOpen &&
    selectorRefreshing &&
    flattenedWorkspaceOptions.length < lastNonEmptyFlattenedWorkspaceOptionsRef.current.length &&
    lastNonEmptyFlattenedWorkspaceOptionsRef.current.length > 0
      ? lastNonEmptyFlattenedWorkspaceOptionsRef.current
      : flattenedWorkspaceOptions;
  const employeeSections = Array.from(
    visibleFlattenedWorkspaceOptions
      .reduce((sections, option) => {
        const team = option.device.employeeTeam;
        const key = team?.id ?? 'other';
        const section = sections.get(key) ?? { label: team?.name ?? 'Other', options: [] };
        section.options.push(option);
        sections.set(key, section);
        return sections;
      }, new Map<string, { label: string; options: typeof visibleFlattenedWorkspaceOptions }>())
      .values()
  )
    .sort((a, b) => a.label.localeCompare(b.label))
    .map(section => ({
      ...section,
      options: [...section.options].sort(
        (a, b) =>
          Number(b.device.employeeTeam?.role === 'Manager') -
          Number(a.device.employeeTeam?.role === 'Manager')
      ),
    }));
  const exactFlattenedSelectedOption = visibleFlattenedWorkspaceOptions.find(
    option => option.device.deviceId === selectedDevice?.deviceId
  );
  const flattenedSelectedOption =
    exactFlattenedSelectedOption ??
    (!selectedDeviceId
      ? (visibleFlattenedWorkspaceOptions.find(
          option => option.workspace.id === selectedWorkspace?.id
        ) ?? visibleFlattenedWorkspaceOptions[0])
      : undefined);
  const selectedLabel =
    flattenedSelectedOption?.label ||
    (selectedDevice ? toEmployeeNameFromDevice(selectedDevice) : null) ||
    (selectedDeviceNameLoading ? 'Loading employee' : null) ||
    (selectedWorkspace ? toWorkspaceEmployeeName(selectedWorkspace) : selectedDeviceLabel);
  const pendingEmployeeSelectionLabel = pendingEmployeeSelection?.label.trim() || null;
  const visibleEmployeeSelectionLabel = pendingEmployeeSelectionLabel
    ? `Contacting ${pendingEmployeeSelectionLabel}...`
    : selectionPending
      ? `Contacting ${selectedLabel}...`
      : selectedLabel;
  const employeeSelectionLoading = selectionPending || Boolean(pendingEmployeeSelection);

  const beginPendingEmployeeSelection = (nextSelection: PendingEmployeeSelection | null): void => {
    if (pendingEmployeeSelectionTimerRef.current !== null) {
      window.clearTimeout(pendingEmployeeSelectionTimerRef.current);
      pendingEmployeeSelectionTimerRef.current = null;
    }
    setPendingEmployeeSelection(nextSelection);
    if (!nextSelection || typeof window === 'undefined') {
      return;
    }
    pendingEmployeeSelectionTimerRef.current = window.setTimeout(() => {
      pendingEmployeeSelectionTimerRef.current = null;
      setPendingEmployeeSelection(current =>
        current?.deviceId === nextSelection.deviceId ? null : current
      );
    }, EMPLOYEE_SELECTION_PENDING_TIMEOUT_MS);
  };

  const refreshSelectorOptions = async () => {
    await Promise.all([Promise.resolve(onRefreshDevices?.()), Promise.resolve(onRefresh?.())]);
  };

  const refreshSelectorOptionsInBackground = () => {
    if (typeof window === 'undefined') {
      return;
    }
    if (selectorRefreshInFlightRef.current) {
      selectorRefreshQueuedRef.current = true;
      return;
    }
    selectorRefreshInFlightRef.current = true;
    setSelectorRefreshing(true);
    void refreshSelectorOptions()
      .catch(() => undefined)
      .finally(() => {
        selectorRefreshInFlightRef.current = false;
        if (selectorRefreshQueuedRef.current) {
          selectorRefreshQueuedRef.current = false;
          refreshSelectorOptionsInBackgroundRef.current();
          return;
        }
        setSelectorRefreshing(false);
      });
  };
  const refreshSelectorOptionsInBackgroundRef = useRef(refreshSelectorOptionsInBackground);
  refreshSelectorOptionsInBackgroundRef.current = refreshSelectorOptionsInBackground;

  useEffect(() => {
    if (!pendingOpen || deferOpenUntilOptionsReady) {
      return;
    }
    if (pendingOpenFallbackTimerRef.current !== null) {
      window.clearTimeout(pendingOpenFallbackTimerRef.current);
      pendingOpenFallbackTimerRef.current = null;
    }
    setPendingOpen(false);
    setOpeningSelectorRefresh(false);
    setOpeningSelectedLabel(null);
    setIsOpen(true);
  }, [deferOpenUntilOptionsReady, pendingOpen]);

  useEffect(() => {
    if (
      selectionPending ||
      !pendingEmployeeSelection ||
      selectedDevice?.deviceId !== pendingEmployeeSelection.deviceId
    ) {
      return;
    }
    beginPendingEmployeeSelection(null);
  }, [pendingEmployeeSelection, selectedDevice?.deviceId, selectedWorkspace?.id, selectionPending]);

  if (!selectedDevice && !selectedWorkspace && visibleFlattenedWorkspaceOptions.length === 0) {
    return null;
  }

  {
    const visibleSelectedLabel = openingSelectedLabel ?? visibleEmployeeSelectionLabel;
    const selectedTooltip = flattenedSelectedOption?.device
      ? getDeviceTooltip(
          flattenedSelectedOption.device,
          flattenedSelectedOption.email,
          flattenedSelectedOption.description
        )
      : selectedLabel;
    return (
      <div ref={containerRef} className="relative min-w-0 w-full max-w-[14rem] shrink">
        <button
          type="button"
          onClick={() => {
            const nextOpen = !isOpen;
            if (!nextOpen) {
              setIsOpen(false);
              setPendingOpen(false);
              setOpeningSelectorRefresh(false);
              setOpeningSelectedLabel(null);
              if (pendingOpenFallbackTimerRef.current !== null) {
                window.clearTimeout(pendingOpenFallbackTimerRef.current);
                pendingOpenFallbackTimerRef.current = null;
              }
              return;
            }
            if (openingSelectorRefresh) {
              return;
            }
            const hasCachedEmployeeOptions =
              flattenedWorkspaceOptions.length > 0 ||
              lastNonEmptyFlattenedWorkspaceOptionsRef.current.length > 0;
            if (deferOpenUntilOptionsReady && !hasCachedEmployeeOptions) {
              setOpeningSelectorRefresh(true);
              setOpeningSelectedLabel(selectedLabel);
              setPendingOpen(true);
              void refreshSelectorOptions().finally(() => {
                if (pendingOpenFallbackTimerRef.current !== null) {
                  window.clearTimeout(pendingOpenFallbackTimerRef.current);
                  pendingOpenFallbackTimerRef.current = null;
                }
                setPendingOpen(false);
                setOpeningSelectorRefresh(false);
                setOpeningSelectedLabel(null);
                setIsOpen(true);
              });
              if (pendingOpenFallbackTimerRef.current !== null) {
                window.clearTimeout(pendingOpenFallbackTimerRef.current);
              }
              pendingOpenFallbackTimerRef.current = window.setTimeout(() => {
                pendingOpenFallbackTimerRef.current = null;
                setPendingOpen(false);
                setOpeningSelectorRefresh(false);
                setOpeningSelectedLabel(null);
                setIsOpen(true);
              }, 1200);
              return;
            }
            setIsOpen(true);
            refreshSelectorOptionsInBackground();
          }}
          className={`relative flex min-h-12 w-full min-w-0 items-center gap-2 overflow-hidden rounded-full border border-neutral-200 bg-white px-4 py-1.5 text-left text-neutral-950 transition-colors duration-200 hover:border-neutral-300 hover:bg-neutral-50 focus:outline-none focus-visible:border-neutral-500 focus-visible:ring-2 focus-visible:ring-neutral-900/20 ${
            employeeSelectionLoading ? 'border-neutral-400 shadow-md' : ''
          }`}
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          aria-label="Select employee"
          aria-busy={employeeSelectionLoading}
          title={selectedTooltip}
        >
          {employeeSelectionLoading ? (
            <span className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-neutral-200">
              <span className="block h-full w-1/2 animate-[employee-selector-progress_1.1s_ease-in-out_infinite] bg-neutral-900" />
            </span>
          ) : null}
          <span className="min-w-0 flex-1" aria-live="polite">
            <span className="block text-[10px] font-medium leading-none text-neutral-500">
              Employee
            </span>
            <span className="flex min-w-0 items-center gap-1.5">
              {selectedDeviceNameLoading || openingSelectorRefresh || employeeSelectionLoading ? (
                <RefreshCw size={11} className="shrink-0 animate-spin text-neutral-500" />
              ) : null}
              <span className="relative mt-1 block h-4 min-w-0 flex-1 overflow-hidden">
                <span
                  key={visibleSelectedLabel}
                  className="block truncate text-[13px] font-semibold leading-4 animate-[employee-selector-label-in_180ms_ease-out]"
                >
                  {visibleSelectedLabel}
                </span>
              </span>
            </span>
          </span>
          <ChevronDown
            size={15}
            className={`shrink-0 text-neutral-600 transition ${isOpen ? 'rotate-180' : ''}`}
          />
        </button>

        {isOpen ? (
          <div
            data-employee-selector-dialog="true"
            className={`absolute left-0 top-[calc(100%+0.6rem)] z-[1000] max-h-[min(30rem,calc(100vh-7rem))] w-[24rem] max-w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-[24px] border border-neutral-200 bg-neutral-50 p-2 text-neutral-950 shadow-lg max-sm:!fixed max-sm:!inset-0 max-sm:!h-[100dvh] max-sm:!max-h-[100dvh] max-sm:!w-screen max-sm:!max-w-none max-sm:!rounded-none max-sm:!border-0 max-sm:!bg-neutral-50 max-sm:!p-0 ${isOpen ? 'flex' : 'hidden'}`}
            onPointerDown={event => event.stopPropagation()}
            onPointerUp={event => event.stopPropagation()}
            onClick={event => event.stopPropagation()}
          >
            <div
              data-employee-selector-mobile-header="true"
              className="hidden flex-none items-center gap-3 border-b border-neutral-200 px-3 pb-3 max-sm:flex"
              style={{
                paddingTop:
                  'calc(var(--aglit-native-safe-area-top, env(safe-area-inset-top)) + 0.75rem)',
              }}
            >
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-full text-neutral-800"
                aria-label="Back"
              >
                <ChevronRight className="h-5 w-5 rotate-180" />
              </button>
              <span className="text-base font-semibold">Employees</span>
            </div>
            <div className="min-h-0 overflow-y-auto overscroll-contain pb-1 pr-1 max-sm:flex-1 max-sm:px-2 max-sm:pb-[env(safe-area-inset-bottom)]">
              {employeeSections.map(section => (
                <section key={section.label} aria-label={section.label} className="space-y-1">
                  <h3 className="px-3 pb-1 pt-3 text-xs font-semibold text-neutral-500">
                    {section.label}
                  </h3>
                  {section.options.map(option => {
                    const workspace = option.workspace;
                    const device = option.device;
                    const isSelected = device.deviceId === selectedDevice?.deviceId;
                    const isPendingSelection =
                      pendingEmployeeSelection?.deviceId === device.deviceId;
                    const metaLine = option.description.trim();
                    const rawDevicePreviewSrc =
                      devicePreviewSrcs?.[device.deviceId] || device.lastDesktopFrameUrl;
                    const normalizedDevicePreviewSrc =
                      typeof rawDevicePreviewSrc === 'string' &&
                      rawDevicePreviewSrc.trim().length > 0
                        ? normalizeDevicePreviewSrc(rawDevicePreviewSrc, {
                            deviceId: device.deviceId,
                          })
                        : null;
                    const devicePreviewSrc = normalizedDevicePreviewSrc
                      ? appendDevicePreviewVersionParam(
                          normalizedDevicePreviewSrc,
                          device.lastDesktopFrameUpdatedAt
                        )
                      : null;
                    const devicePreviewFailureKey = `${device.deviceId}:${workspace.id}:${
                      isDeviceLatestFramePreviewSrc(devicePreviewSrc)
                        ? 'latest'
                        : (device.lastDesktopFrameUpdatedAt ?? '')
                    }:${devicePreviewSrc ?? ''}`;
                    const devicePreviewFailed =
                      devicePreviewSrc !== null &&
                      failedDevicePreviewKeys.has(devicePreviewFailureKey);
                    const hasDevicePreviewSrc =
                      typeof devicePreviewSrc === 'string' &&
                      devicePreviewSrc.trim().length > 0 &&
                      !devicePreviewFailed;
                    const visibleDevicePreviewSrc =
                      typeof devicePreviewSrc === 'string' &&
                      devicePreviewSrc.trim().length > 0 &&
                      !devicePreviewFailed
                        ? devicePreviewSrc
                        : null;
                    const deviceTypeLine = [
                      formatDeviceTypeLine(device),
                      ...(device.attachedDevices ?? []).map(attached => attached.displayName),
                    ]
                      .filter(Boolean)
                      .join(' · ');
                    const tooltip = getDeviceTooltip(device, option.email, metaLine);
                    const isDeletable = canDeleteDevice(device);
                    const href = getEmployeeOptionHref(device.deviceId);
                    return (
                      <div key={`${device.deviceId}:${workspace.id}`} className="group relative">
                        <a
                          href={href}
                          title={tooltip}
                          onClick={event => {
                            if (!shouldHandleEmployeeOptionClickInApp(event)) {
                              return;
                            }
                            event.preventDefault();
                            beginPendingEmployeeSelection({
                              deviceId: device.deviceId,
                              label: option.label,
                            });
                            onSelectDevice(device.deviceId);
                            setIsOpen(false);
                          }}
                          className={`flex w-full min-w-0 items-center gap-3 rounded-[14px] border py-2.5 pl-3 text-left transition ${
                            isSelected
                              ? 'border-neutral-300 bg-neutral-100'
                              : isPendingSelection
                                ? 'border-neutral-300 bg-neutral-50'
                                : 'border-transparent bg-white hover:border-neutral-200 hover:bg-neutral-50'
                          } ${
                            onOpenAgentSettings && onDeleteDevice && isDeletable
                              ? 'pr-20'
                              : onOpenAgentSettings || (onDeleteDevice && isDeletable)
                                ? 'pr-12'
                                : 'pr-3'
                          }`}
                        >
                          <EmployeeStreamThumbnail
                            src={hasDevicePreviewSrc ? visibleDevicePreviewSrc : null}
                            platform={device.platform}
                            onError={() => {
                              setFailedDevicePreviewKeys(current => {
                                if (current.has(devicePreviewFailureKey)) return current;
                                const next = new Set(current);
                                next.add(devicePreviewFailureKey);
                                return next;
                              });
                            }}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-semibold text-neutral-950">
                              {isPendingSelection ? (
                                `Contacting ${option.label}...`
                              ) : (
                                <>
                                  {option.label}
                                  {device.employeeTeam ? (
                                    <span className="text-xs font-normal">
                                      {' '}
                                      ({device.employeeTeam.role})
                                    </span>
                                  ) : null}
                                </>
                              )}
                            </span>
                            {metaLine ? (
                              <span className="mt-0.5 block truncate text-[11px] text-neutral-500">
                                {metaLine}
                              </span>
                            ) : null}
                            {deviceTypeLine ? (
                              <span className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-neutral-500">
                                <DevicePlatformBrandIcon
                                  platform={device.platform}
                                  className="h-3 w-3 shrink-0 text-neutral-500"
                                />
                                <span className="truncate">{deviceTypeLine}</span>
                              </span>
                            ) : null}
                            {option.email ? (
                              <span className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-neutral-500">
                                <Mail size={12} className="shrink-0" aria-hidden="true" />
                                <span className="truncate">{option.email}</span>
                              </span>
                            ) : null}
                          </span>
                        </a>
                        {onOpenAgentSettings ? (
                          <button
                            type="button"
                            title={`Agent settings for ${option.label}`}
                            aria-label={`Agent settings for ${option.label}`}
                            onClick={event => {
                              event.preventDefault();
                              event.stopPropagation();
                              setIsOpen(false);
                              onOpenAgentSettings({
                                agentId: option.agentId,
                                agentName: option.label,
                                workspace,
                                device,
                              });
                            }}
                            className={`absolute top-1/2 z-10 inline-grid h-8 w-8 -translate-y-1/2 place-items-center rounded-[10px] text-neutral-500 transition hover:bg-neutral-200 hover:text-neutral-950 focus:bg-neutral-200 focus:text-neutral-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20 ${
                              onDeleteDevice && isDeletable ? 'right-11' : 'right-2'
                            }`}
                          >
                            <Settings size={14} aria-hidden="true" />
                          </button>
                        ) : null}
                        {onDeleteDevice && isDeletable ? (
                          <button
                            type="button"
                            title={`Terminate ${option.label}`}
                            aria-label={`Terminate ${option.label}`}
                            onClick={event => {
                              event.preventDefault();
                              event.stopPropagation();
                              void onDeleteDevice(device.deviceId);
                            }}
                            className="absolute right-2 top-1/2 inline-grid h-8 w-8 -translate-y-1/2 place-items-center rounded-[10px] text-neutral-400 opacity-0 transition hover:bg-red-50 hover:text-red-600 focus:bg-red-50 focus:text-red-600 focus:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500/20 group-hover:opacity-100 group-focus-within:opacity-100"
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        ) : null}
                      </div>
                    );
                  })}
                </section>
              ))}
            </div>
            <div className="border-t border-neutral-200 px-2 pb-1.5 pt-2">
              <button
                type="button"
                onClick={() => {
                  setNewHireDialogOpen(true);
                  setIsOpen(false);
                }}
                className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-[12px] bg-neutral-950 px-3 text-[12px] font-semibold text-white shadow-sm transition hover:bg-neutral-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
              >
                <UserPlus size={15} aria-hidden="true" />
                New Hire
              </button>
            </div>
          </div>
        ) : null}
        {newHireDialogOpen ? (
          <div className="fixed inset-0 z-[1200] flex items-center justify-center bg-neutral-950/35 px-4">
            <div className="w-full max-w-[26rem] rounded-[18px] border border-neutral-200 bg-white p-5 text-neutral-950 shadow-2xl">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-[15px] font-semibold">New hire setup</h2>
                  <p className="mt-1 text-[12px] leading-5 text-neutral-600">
                    Email allen@aglit.ai to acquire a new employee profile.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setNewHireDialogOpen(false)}
                  className="inline-grid h-8 w-8 shrink-0 place-items-center rounded-full text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/10"
                  aria-label="Close new hire dialog"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
              <div className="mt-4 rounded-[12px] border border-neutral-200 bg-neutral-50 p-3">
                <p className="text-[12px] font-semibold text-neutral-900">Employee bundle</p>
                <p className="mt-1 text-[12px] leading-5 text-neutral-600">
                  Email account, managed computer, phone number, printers, workspace access, app
                  access, device enrollment, and security policy setup.
                </p>
              </div>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setNewHireDialogOpen(false)}
                  className="rounded-[10px] border border-neutral-200 bg-white px-3 py-2 text-[12px] font-semibold text-neutral-700 transition hover:bg-neutral-50"
                >
                  Close
                </button>
                <a
                  href="mailto:allen@aglit.ai?subject=New%20hire%20employee%20setup"
                  className="rounded-[10px] bg-neutral-950 px-3 py-2 text-[12px] font-semibold text-white transition hover:bg-neutral-800"
                >
                  Email allen@aglit.ai
                </a>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    );
  }
});
