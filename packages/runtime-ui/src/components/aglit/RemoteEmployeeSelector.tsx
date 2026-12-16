import { EmployeeSelectorTriggerContent, employeeSelectorTriggerClassName } from './EmployeeSelectorTriggerContent';
import { useEmployeeConnectionWarnings } from '../../hooks/useEmployeeConnectionWarnings';
import { EmployeeConnectionWarning } from './EmployeeConnectionWarning';
import { useEmployeeDeviceInventory } from './useEmployeeDeviceInventory';
import { invalidateRemoteDeviceInventory } from '../../stores/remoteDeviceInventory';
import { HoverScrollTitle } from '../chat/shared/HoverScrollTitle';
import { EmployeeDeviceList } from './EmployeeDeviceList';
import { resolveEmployeeSettingsTarget } from './employee-settings-target';
import { getMobileComputersBridge } from '../../../../host-setup-shared/src/contracts/mobile-computers';
import { useAgentConfigStore } from '../../stores/agentConfigStore';
import { PERSONAL_TEAM_NAME } from '@aglit-ai/runtime-api/provider/employee-profiles';
import { MobileComputerEmployees, MobileEmployeeLoginFooter, useMobileEmployeeRuntime } from './MobileComputerEmployees';
import { mobileNativeRuntimeBridge, mobileNativeRuntimeDeviceId } from '../../api/private-native-runtime';
import { buildRemoteAccessViewPath } from '@/config/api';
import { matchRemoteBrowserRoute } from '@aglit-ai/types';
import { useEscapeToClose } from '@/hooks/useEscapeToClose';
import { useNativeWorkspaceEmployees } from '../../hooks/useNativeWorkspaceEmployees';
import { useLocalDeviceId } from '../../hooks/useLocalDevice';
import { normalizeDesktopPlatform } from '../chat/shared/DesktopPlatformIcon';
import { isLocalComputerSetupSurface, readComputerSetupCapabilities, type ComputerSetupCapabilities, type ComputerSetupKind } from '../../api/computer-setup-capabilities';
import { AddEmployeeComputerDialog } from './AddEmployeeComputerDialog';

import { type MouseEvent, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  ChevronRight,
  Mail,
  Monitor,
  MonitorSmartphone,
  Plus,
  Settings,
  Trash2,
} from 'lucide-react';

import { HostComputerOptions } from './HostComputerOptions';
import { DesktopPlatformIcon } from '../chat/shared/DesktopPlatformIcon';
import {
  EmployeeStreamThumbnail,
  resolveEmployeeDesktopPreview,
  useWarmEmployeePreview,
} from './EmployeeStreamThumbnail';
import type { RemoteHeaderDeviceOption } from './RemoteDeviceSelector';
import {
  formatDeviceTypeLine,
  getDeviceEmployeeEmployeeId,
  getDeviceEmployeeEmail,
  getDeviceTooltip,
  mergeCanonicalDeviceOptions,
  toEmployeeNameFromDevice,
  toFallbackDeviceLabel,
} from './RemoteEmployeeSelector.model';

interface RemoteEmployeeSelectorProps {
  devices: readonly RemoteHeaderDeviceOption[];
  selectedDeviceId: string;
  onRefreshDevices?: () => Promise<void> | void;
  onSelectDevice: (deviceId: string) => void;
  onDeleteDevice?: (deviceId: string) => void | Promise<void>;
  onRefresh?: () => Promise<void> | void;
  refreshing?: boolean;
  devicePreviewSrcs?: Record<string, string>;
  deferOpenUntilOptionsReady?: boolean;
  onOpenAgentSettings?: (target: {
    employeeId: string;
    agentName: string;
    device?: RemoteHeaderDeviceOption;
    onDeleteEmployee?: () => void | Promise<void>;
  }) => void;
}


export { toEmployeeNameFromDevice } from './RemoteEmployeeSelector.model';

const computerSetupButtonClass = 'flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm font-medium hover:bg-[var(--aglit-color-soft)] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring';


const DevicePlatformBrandIcon = ({
  platform,
  className,
}: {
  platform?: RemoteHeaderDeviceOption['platform'];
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

const getEmployeeOptionHref = (device: RemoteHeaderDeviceOption): string => {
  const currentPath =
    typeof window !== 'undefined' && typeof window.location?.pathname === 'string'
      ? window.location.pathname
      : '';
  return buildRemoteAccessViewPath(device.deviceId, {
    employeeId: device.employeeId,
    page: matchRemoteBrowserRoute(currentPath)?.routeId === 'tasks' ? 'tasks' : 'new-chat',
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
  onRefresh,
  devicePreviewSrcs,
  deferOpenUntilOptionsReady = false,
  onOpenAgentSettings,
}: RemoteEmployeeSelectorProps) {
  const workspace = useNativeWorkspaceEmployees();
  const phoneDeviceId = useLocalDeviceId();
  const localEmployee = workspace.computers.find(employee => employee.local);
  const effectiveSelectedDeviceId = workspace.peer?.deviceId ?? localEmployee?.deviceId ?? selectedDeviceId;
  const [actionError, setActionError] = useState('');
  const [actionStatus, setActionStatus] = useState('');
  const [removal, setRemoval] = useState<{ id: string; name: string } | null>(null);
  const [removing, setRemoving] = useState(false);
  const cancelRemovalRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (removal) cancelRemovalRef.current?.focus();
  }, [removal]);
  const [isOpen, setIsOpen] = useState(false);
  useEffect(() => {
    if (!isOpen && !removing) setRemoval(null);
  }, [isOpen, removing]);
  const [setupCapabilities, setSetupCapabilities] = useState<ComputerSetupCapabilities | null>(null);
  const [setupKind, setSetupKind] = useState<ComputerSetupKind | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const focusMenuOnOpen = useRef(false);
  const localSetup = isLocalComputerSetupSurface();
  useEffect(() => {
    if (!isOpen || !localSetup) return;
    let current = true;
    void readComputerSetupCapabilities().then(capabilities => {
      if (current) setSetupCapabilities(capabilities);
    });
    return () => { current = false; };
  }, [isOpen, localSetup]);
  const settingsRequest = useRef(0);
  const deviceInventory = useEmployeeDeviceInventory(isOpen,selectedDeviceId);
  const connectionWarnings = useEmployeeConnectionWarnings(devices);
  const [openingSelectorRefresh, setOpeningSelectorRefresh] = useState(false);
  const [pendingOpen, setPendingOpen] = useState(false);
  const [openingSelectedLabel, setOpeningSelectedLabel] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuListRef = useRef<HTMLDivElement | null>(null);
  const [menuPosition, setMenuPosition] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    maxHeight: number;
  }>();
  const pendingOpenFallbackTimerRef = useRef<number | null>(null);
  const selectorRefreshInFlightRef = useRef(false);
  const selectorRefreshQueuedRef = useRef(false);
  const [selectorRefreshing, setSelectorRefreshing] = useState(false);

  useEscapeToClose(isOpen, () => setIsOpen(false), 1000);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const anchor = containerRef.current;
    const menu = menuRef.current;
    const list = menuListRef.current;
    if (!anchor || !menu || !list) return;

    const viewport = window.visualViewport;
    let anchorRect = anchor.getBoundingClientRect();
    const updatePosition = (rect: DOMRect) => {
      anchorRect = rect;
      const { clientWidth, clientHeight } = document.documentElement;
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportHeight = viewport?.height ?? clientHeight;
      const viewportBottom = viewportTop + viewportHeight;
      menu.style.setProperty('--employee-selector-viewport-top', `${viewportTop}px`);
      menu.style.setProperty('--employee-selector-viewport-height', `${viewportHeight}px`);
      const edge = 16;
      const gap = 10;
      const top = Math.max(viewportTop + edge, rect.bottom + gap);
      const aboveBottom = Math.min(viewportBottom - edge, rect.top - gap);
      const spaceBelow = Math.max(0, viewportBottom - top - edge);
      const spaceAbove = Math.max(0, aboveBottom - viewportTop - edge);
      const preferredHeight = Math.min(480, menu.offsetHeight + list.scrollHeight - list.clientHeight);
      const openAbove = preferredHeight > spaceBelow && spaceAbove > spaceBelow;
      setMenuPosition({
        left: Math.max(edge, Math.min(rect.left, clientWidth - menu.offsetWidth - edge)),
        top: openAbove ? undefined : top,
        bottom: openAbove ? clientHeight - aboveBottom : undefined,
        maxHeight: Math.min(480, openAbove ? spaceAbove : spaceBelow),
      });
    };
    const update = () => updatePosition(anchor.getBoundingClientRect());

    // The chat layout can move the button without resizing it.
    const followAnchor = () => {
      const rect = anchor.getBoundingClientRect();
      if (rect.left !== anchorRect.left || rect.top !== anchorRect.top || rect.bottom !== anchorRect.bottom) {
        updatePosition(rect);
      }
      frame = window.requestAnimationFrame(followAnchor);
    };
    let frame = window.requestAnimationFrame(followAnchor);

    updatePosition(anchorRect);
    const observer = new ResizeObserver(update);
    observer.observe(menu);
    window.addEventListener('resize', update);
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', update);
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
    };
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
      if (target instanceof Element && target.closest('.employee-removal-overlay, .employee-settings-overlay')) return;
      if (containerRef.current?.contains(target) || menuRef.current?.contains(target)) {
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
    };
  }, []);

  const normalizedDevices = useMemo(() => {
    if (!workspace.computers.length) return mergeCanonicalDeviceOptions(devices);
    const employees: RemoteHeaderDeviceOption[] = workspace.computers.map(employee => {
      const computer = employee.devices.find(device => device.deviceId === employee.deviceId);
      const platform = normalizeDesktopPlatform(computer?.platform);
      return { deviceId: employee.deviceId, employeeId: employee.employeeId, deviceName: employee.name,
        agentEmailBoxes: [{ employeeId: employee.employeeId }],
        ...(platform === 'apple' ? { platform: 'mac' as const } : platform === 'windows' ? { platform: 'win' as const } : computer?.platform === 'linux' ? { platform: 'linux' as const } : {}) };
    });
    return mergeCanonicalDeviceOptions(employees);
  }, [devices, workspace.computers]);

  const selectedDevice =
    normalizedDevices.find(device => device.deviceId === effectiveSelectedDeviceId) ??
    (!effectiveSelectedDeviceId ? normalizedDevices[0] : undefined);
  const selectedDeviceNameLoading = Boolean(effectiveSelectedDeviceId && !selectedDevice);
  const toDeviceLabel = (device: RemoteHeaderDeviceOption): string =>
    typeof device.deviceName === 'string' && device.deviceName.trim().length > 0
      ? device.deviceName
      : toFallbackDeviceLabel(device.deviceId);
  const selectedDeviceLabel = selectedDevice ? toDeviceLabel(selectedDevice) : 'Loading computer';
  const employeeOptions = useMemo(() => normalizedDevices.map(device => ({
    device, label: toEmployeeNameFromDevice(device),
    employeeId: getDeviceEmployeeEmployeeId(device) || '',
    description: '', email: getDeviceEmployeeEmail(device) || '',
  })).sort((a,b) => a.label.localeCompare(b.label, undefined, {sensitivity:'base', numeric:true})), [normalizedDevices]);
  const lastNonEmptyEmployeeOptionsRef = useRef(employeeOptions);
  useEffect(() => {
    const previousOptions = lastNonEmptyEmployeeOptionsRef.current;
    const shouldKeepPreviousOpenOptions =
      isOpen &&
      selectorRefreshing &&
      previousOptions.length > 0 &&
      employeeOptions.length < previousOptions.length;
    if (!shouldKeepPreviousOpenOptions) {
      lastNonEmptyEmployeeOptionsRef.current = employeeOptions;
    }
  }, [employeeOptions, isOpen, selectorRefreshing]);
  const visibleEmployeeOptions =
    isOpen &&
    selectorRefreshing &&
    employeeOptions.length < lastNonEmptyEmployeeOptionsRef.current.length &&
    lastNonEmptyEmployeeOptionsRef.current.length > 0
      ? lastNonEmptyEmployeeOptionsRef.current
      : employeeOptions;
  const useNativeEmployeeCatalog = Boolean(mobileNativeRuntimeBridge());
  // The phone is already listed by the mobile picker, including when another computer is selected.
  const phoneBridge = useMobileEmployeeRuntime();
  const phonePickerDeviceId = phoneBridge ? phoneDeviceId : null;

  // Only the selected computer is already connected. Do not wake the rest of the roster.
  useWarmEmployeePreview(
    selectedDevice && !useNativeEmployeeCatalog &&
      selectedDevice.deviceId !== phonePickerDeviceId &&
      selectedDevice.deviceId !== mobileNativeRuntimeDeviceId()
      ? resolveEmployeeDesktopPreview({
          ...selectedDevice,
          lastDesktopFrameUrl: devicePreviewSrcs?.[selectedDevice.deviceId] || selectedDevice.lastDesktopFrameUrl,
        }).src
      : null
  );
  const employeeSections = Array.from(
    visibleEmployeeOptions
      .filter(option =>
        !useNativeEmployeeCatalog &&
        option.device.deviceId !== phonePickerDeviceId &&
        option.device.deviceId !== mobileNativeRuntimeDeviceId()
      )
      .reduce((sections, option) => {
        const team = option.device.employeeTeam;
        const key = team ? `team:${team.id}` : 'personal';
        const teamName = team?.name?.trim() || PERSONAL_TEAM_NAME;
        const label = team?.ownerEmail ? `${teamName} (${team.ownerEmail})` : teamName;
        const section = sections.get(key) ?? { id: key, label, options: [] };
        section.options.push(option);
        sections.set(key, section);
        return sections;
      }, new Map<string, { id: string; label: string; options: typeof visibleEmployeeOptions }>())
      .values()
  )
    // Options are already sorted by name; each team keeps that order.
    .sort((a, b) => a.label.localeCompare(b.label));
  const exactFlattenedSelectedOption = visibleEmployeeOptions.find(
    option => option.device.deviceId === selectedDevice?.deviceId
  );
  const flattenedSelectedOption = exactFlattenedSelectedOption ??
    (!effectiveSelectedDeviceId ? visibleEmployeeOptions[0] : undefined);
  const selectedLabel =
    flattenedSelectedOption?.label ||
    (selectedDevice ? toEmployeeNameFromDevice(selectedDevice) : null) ||
    (selectedDeviceNameLoading ? 'Loading employee' : null) ||
    selectedDeviceLabel;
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
    if (!isOpen || !focusMenuOnOpen.current) return;
    const menu = menuRef.current;
    if (!menu) return;
    menu.focus({ preventScroll: true });
    focusMenuOnOpen.current = false;
  }, [isOpen]);

  // The phone lists its own computers independently of the remote directory.
  const emptyDirectory = !selectedDevice && visibleEmployeeOptions.length === 0;
  if (!localSetup && !phoneBridge && emptyDirectory) {
    return null;
  }

  {
    const isLocalEmployee = Boolean(localEmployee && selectedDevice?.employeeId === localEmployee.employeeId);
    const visibleSelectedLabel = openingSelectedLabel ?? (
      !effectiveSelectedDeviceId && phoneBridge && emptyDirectory ? 'This Phone' :
      localSetup && !effectiveSelectedDeviceId && !selectedDevice ? 'Employees' : selectedLabel
    );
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
          ref={triggerRef}
          type="button"
          onClick={event => {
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
            focusMenuOnOpen.current = event.detail === 0;
            setSetupCapabilities(null);
            const focusedElement = document.activeElement;
            if ((mobileNativeRuntimeBridge() || window.matchMedia('(pointer: coarse)').matches) &&
                focusedElement instanceof HTMLElement &&
                (focusedElement.isContentEditable || focusedElement.matches('input, textarea'))) {
              focusedElement.blur();
            }
            const hasCachedEmployeeOptions =
              employeeOptions.length > 0 ||
              lastNonEmptyEmployeeOptionsRef.current.length > 0;
            if (deferOpenUntilOptionsReady && !hasCachedEmployeeOptions && !getMobileComputersBridge()) {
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
            // Opening the selector is the one explicit re-read; other changes are pushed.
            invalidateRemoteDeviceInventory();
            refreshSelectorOptionsInBackground();
          }}
          className={employeeSelectorTriggerClassName}
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          aria-label="Select employee"
          title={selectedTooltip}
        >
          <EmployeeSelectorTriggerContent
            label={visibleSelectedLabel}
            open={isOpen}
            isCurrent={isLocalEmployee}
            loading={selectedDeviceNameLoading || openingSelectorRefresh}
          />
        </button>

        {isOpen ? createPortal(
          <div
            ref={menuRef}
            tabIndex={-1}
            style={{ ...menuPosition, zIndex: 100150 }}
            data-employee-selector-dialog="true"
            className={`fixed w-[24rem] max-w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-[24px] border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-raised)] p-2 text-[var(--aglit-color-text)] shadow-lg max-sm:!inset-x-0 max-sm:!bottom-auto max-sm:!top-[var(--employee-selector-viewport-top,0px)] max-sm:!h-[var(--employee-selector-viewport-height,100dvh)] max-sm:!max-h-none max-sm:!w-screen max-sm:!max-w-none max-sm:!rounded-none max-sm:!border-0 max-sm:!bg-[var(--aglit-color-raised)] max-sm:!p-0 ${isOpen ? 'flex' : 'hidden'}`}
            onPointerDown={event => event.stopPropagation()}
            onPointerUp={event => event.stopPropagation()}
            onClick={event => event.stopPropagation()}
          >
            <div
              data-employee-selector-mobile-header="true"
              className="hidden flex-none items-center gap-3 border-b border-[var(--aglit-line-soft)] px-3 pb-3 max-sm:flex"
              style={{
                paddingTop:
                  'calc(var(--aglit-native-safe-area-top, env(safe-area-inset-top)) + 0.75rem)',
              }}
            >
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-full text-[var(--aglit-color-text)]"
                aria-label="Back"
              >
                <ChevronRight className="h-5 w-5 rotate-180" />
              </button>
              <span className="text-base font-semibold">Employees</span>
            </div>
            <div ref={menuListRef} className="min-h-0 overflow-y-auto overscroll-contain pb-1 pr-1 max-sm:flex-1 max-sm:px-2 max-sm:pb-[env(safe-area-inset-bottom)]">
              {actionError && <p role="alert" className="px-3 py-2 text-xs text-[var(--aglit-color-danger)]">{actionError}</p>}
              {actionStatus && <p role="status" className="px-3 py-2 text-xs text-[var(--aglit-color-secondary)]">{actionStatus}</p>}
              {removal && onDeleteDevice ? (
                <div role="group" aria-label="Confirm computer removal" className="mx-2 space-y-2 rounded-xl border border-[var(--aglit-line-soft)] p-3 text-xs">
                  <p>Remove <strong>{removal.name}</strong> from your account? Its remote access will end. Chats and files stay on that computer.</p>
                  <div className="flex gap-3">
                    <button ref={cancelRemovalRef} type="button" disabled={removing} onClick={() => setRemoval(null)}>Cancel</button>
                    <button type="button" disabled={removing} className="font-semibold text-[var(--aglit-color-danger)]"
                      onClick={async () => {
                        setRemoving(true);
                        setActionError('');
                        try {
                          await onDeleteDevice(removal.id);
                          setRemoval(null);
                        } catch (error) {
                          setActionError(error instanceof Error ? error.message : 'Could not remove that computer');
                        } finally {
                          setRemoving(false);
                        }
                      }}>{removing ? 'Removing…' : 'Remove computer'}</button>
                  </div>
                </div>
              ) : null}
              {workspace.error && <p role="status" className="px-3 py-2 text-xs text-[var(--aglit-color-secondary)]">{workspace.error}<button type="button" className="ml-2 underline" onClick={workspace.retry}>Retry</button></p>}
              <HostComputerOptions onClose={() => setIsOpen(false)} />
              <MobileComputerEmployees inventory={deviceInventory} includeRemote={useNativeEmployeeCatalog} onClose={() => setIsOpen(false)} />
              {employeeSections.map(section => (
                <section key={section.id} aria-label={section.label} className="space-y-1">
                  <h3 className="px-3 pb-1 pt-3 text-xs font-semibold text-[var(--aglit-color-secondary)]">
                    {section.label}
                  </h3>
                  {section.options.map(option => {
                    const device = option.device;
                    const isSelected = device.deviceId === selectedDevice?.deviceId;
                    const metaLine = option.description.trim();
                    const devicePreviewSrc = resolveEmployeeDesktopPreview({
                      ...device,
                      lastDesktopFrameUrl: devicePreviewSrcs?.[device.deviceId] || device.lastDesktopFrameUrl,
                    }).src;
                    const deviceTypeLine = formatDeviceTypeLine(device);
                    const tooltip = getDeviceTooltip(device, option.email, metaLine);
                    const href = getEmployeeOptionHref(device);
                    const warning = connectionWarnings.get(device.deviceId);
                    const canRemove = device.owned === true && Boolean(onDeleteDevice);
                    return (
                      <div key={device.deviceId} className="group relative">
                        <a
                          href={href}
                          title={warning ?? tooltip}
                          onClick={event => {
                            if (!shouldHandleEmployeeOptionClickInApp(event)) {
                              return;
                            }
                            event.preventDefault();
                            if (workspace.computers.some(employee => employee.deviceId === device.deviceId)) {
                              if (workspace.select(device.deviceId)) setIsOpen(false);
                            } else {
                              onSelectDevice(device.deviceId);
                              setIsOpen(false);
                            }
                          }}
                          className={`flex w-full min-w-0 items-center gap-3 rounded-[14px] border py-2.5 pl-3 text-left transition ${
                            isSelected
                              ? 'border-[var(--aglit-line-soft)] bg-[var(--aglit-color-raised)]'
                              : 'border-transparent bg-[var(--aglit-color-surface)] hover:border-[var(--aglit-line-soft)] hover:bg-[var(--aglit-color-raised)]'
                          } ${canRemove ? 'pr-20' : 'pr-12'}`}
                        >
                          <EmployeeStreamThumbnail
                            src={devicePreviewSrc}
                            platform={device.platform}

                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold text-[var(--aglit-color-text)]">
                              {warning && <EmployeeConnectionWarning message={warning} />}
                              <span className="truncate">{option.label}</span>
                              {localEmployee?.employeeId === option.employeeId ? <span className="shrink-0 text-[11px] font-normal text-[var(--aglit-color-secondary)]">(This Employee)</span> : null}
                            </span>
                            {metaLine || device.appVersion ? (
                              <span className="mt-0.5 block truncate text-[11px] text-[var(--aglit-color-secondary)]">
                                {[device.appVersion && `Runtime ${device.appVersion}`, metaLine].filter(Boolean).join(' • ')}
                              </span>
                            ) : null}
                            {deviceTypeLine ? (
                              <HoverScrollTitle autoScrollAfterMs={3000} holdToScroll pixelsPerSecond={18} label={`Devices for ${option.label}`}
                                className="mt-1 text-[11px] text-[var(--aglit-color-secondary)]">
                                <span className="inline-flex items-center gap-3">
                                <span className="inline-flex shrink-0 items-center gap-1.5">
                                  <DevicePlatformBrandIcon
                                    platform={device.platform}
                                    className="h-3 w-3 shrink-0 text-[var(--aglit-color-secondary)]"
                                  />
                                  <span>{deviceTypeLine}</span>
                                </span>
                                <EmployeeDeviceList deviceId={device.deviceId} employeeName={option.label}
                                  inventory={deviceInventory} knownDevices={device.attachedDevices} />
                                </span>
                              </HoverScrollTitle>
                            ) : null}
                            {option.email ? (
                              <span className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-[var(--aglit-color-secondary)]">
                                <Mail size={12} className="shrink-0" aria-hidden="true" />
                                <span className="truncate">{option.email}</span>
                              </span>
                            ) : null}
                          </span>
                        </a>
                        {canRemove && (
                          <button type="button" aria-label={`Remove ${option.label} computer`} title="Remove computer"
                            onClick={() => { setActionError(''); setRemoval({ id: device.deviceId, name: [option.label, deviceTypeLine].filter(Boolean).join(' · ') }); }}
                            disabled={removing}
                            className="absolute right-10 top-1/2 inline-grid h-8 w-8 -translate-y-1/2 place-items-center rounded-[10px] text-[var(--aglit-color-secondary)] hover:bg-[var(--aglit-color-raised)] focus-visible:ring-2">
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        )}
                        {onOpenAgentSettings && (
                          <button
                            type="button"
                            title={`Employee Settings for ${option.label}`}
                            aria-label={`Employee Settings for ${option.label}`}
                            onClick={event => {
                              event.preventDefault();
                              event.stopPropagation();
                              setActionError(''); setActionStatus('');
                              const request = ++settingsRequest.current;
                              const bridge = getMobileComputersBridge();
                              const isCurrent = () => request === settingsRequest.current && bridge === getMobileComputersBridge() && Boolean(containerRef.current);
                              const settingsTarget = (employeeId: string, local?: boolean) => ({
                                employeeId, agentName: option.label, device: local ? undefined : device,
                                onDeleteEmployee: onDeleteDevice ? () => onDeleteDevice(device.deviceId) : undefined,
                              });
                              const openSettings = (employeeId: string, local?: boolean) => {
                                setIsOpen(false);
                                onOpenAgentSettings(settingsTarget(employeeId, local));
                              };
                              // Open from the public-API roster at once; a device handshake can
                              // take many seconds. The device's own answer still wins if it differs.
                              // The original desktop resolves over IPC, so it keeps the exact path.
                              const rosterEmployeeId = typeof window !== 'undefined' && window.electronAPI?.invoke ? '' : device.employeeId?.trim() || option.employeeId.trim();
                              if (rosterEmployeeId) openSettings(rosterEmployeeId);
                              else setActionStatus('Opening employee settings…');
                              const opened = rosterEmployeeId ? useAgentConfigStore.getState() : null;
                              const menu = menuRef.current;
                              void resolveEmployeeSettingsTarget(device.deviceId).then(target => {
                                if (!isCurrent()) return;
                                if (opened) {
                                  if (opened.isOpen && useAgentConfigStore.getState() === opened && (target.employeeId !== rosterEmployeeId || target.local)) {
                                    opened.setTarget({ ...opened.target, ...settingsTarget(target.employeeId, target.local) });
                                  }
                                } else if (menu && menuRef.current === menu) {
                                  openSettings(target.employeeId, target.local);
                                }
                              }).catch(error => {
                                if (!opened && isCurrent() && menuRef.current === menu) setActionError(error instanceof Error ? error.message : 'Employee settings unavailable');
                              }).finally(() => { if (isCurrent()) setActionStatus(''); });
                            }}
                            className="absolute right-2 top-1/2 z-10 inline-grid h-8 w-8 -translate-y-1/2 place-items-center rounded-[10px] text-[var(--aglit-color-secondary)] transition hover:bg-[var(--aglit-color-raised)] hover:text-[var(--aglit-color-text)] focus:bg-[var(--aglit-color-raised)] focus:text-[var(--aglit-color-text)] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring/20 sm:[@media(hover:hover)]:opacity-0 sm:[@media(hover:hover)]:group-hover:opacity-100 sm:[@media(hover:hover)]:group-focus-within:opacity-100"
                          >
                            <Settings size={14} aria-hidden="true" />
                          </button>
                        )}

                      </div>
                    );
                  })}
                </section>
              ))}
              {localSetup && setupCapabilities && (
                <div className="mt-2 space-y-1 border-t border-[var(--aglit-line-soft)] pt-2" aria-label="Add an employee">
                  <button type="button" className={computerSetupButtonClass} onClick={() => { setSetupKind('vm'); setIsOpen(false); }}>
                    <Monitor size={16} className="shrink-0" aria-hidden="true" /> Add employee on a virtual computer
                  </button>
                  {setupCapabilities.thisMachine.allowed && (
                    <button type="button" className={computerSetupButtonClass} onClick={() => { setSetupKind('this-machine'); setIsOpen(false); }}>
                      <Plus size={16} className="shrink-0" aria-hidden="true" /> Add employee on this {setupCapabilities.platform === 'win32' ? 'PC' : 'Mac'}
                    </button>
                  )}
                </div>
              )}
            </div>
            <MobileEmployeeLoginFooter onClose={() => setIsOpen(false)} />
          </div>, document.body
        ) : null}
        {setupKind && setupCapabilities && <AddEmployeeComputerDialog kind={setupKind} capability={setupCapabilities} onClose={() => {
          setSetupKind(null);
          triggerRef.current?.focus({ preventScroll: true });
        }} />}

      </div>
    );
  }
});
