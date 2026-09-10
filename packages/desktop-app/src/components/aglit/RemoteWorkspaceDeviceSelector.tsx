/* eslint-disable max-lines */
import { type AglitWorkspace, isDefaultWorkspace } from '@/components/aglit/aglitWorkspaceModel';
import { SecureImage } from '@/components/shared/SecureMedia';
import { buildRemoteAccessViewPath, resolveWorkspaceIconUrl } from '@/config/api';
import { useEscapeToClose } from '@/hooks/useEscapeToClose';

import { type MouseEvent, memo, useEffect, useMemo, useRef, useState } from 'react';

import { Faker, en } from '@faker-js/faker';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  HardDrive,
  Mail,
  MemoryStick,
  MonitorSmartphone,
  RefreshCw,
  Settings,
  Trash2,
  User,
  UserPlus,
  X,
} from 'lucide-react';

import type { RemoteHeaderDeviceOption } from './RemoteDeviceSelector';

interface RemoteWorkspaceDeviceSelectorProps {
  devices: readonly RemoteHeaderDeviceOption[];
  selectedDeviceId: string;
  onRefreshDevices?: () => Promise<void> | void;
  onSelectDevice: (deviceId: string) => void;
  onDeleteDevice?: (deviceId: string) => void | Promise<void>;
  workspaces: readonly AglitWorkspace[];
  selectedWorkspaceId: string;
  onSelectWorkspace: (workspaceId: string) => void;
  onSelectDeviceWorkspace?: (deviceId: string, workspaceId: string) => void;
  onRefresh?: () => Promise<void> | void;
  refreshing?: boolean;
  flattenWorkspaces?: boolean;
  workspaceDeviceLabels?: Record<string, string>;
  workspaceDeviceDescriptions?: Record<string, string>;
  workspaceDeviceEmails?: Record<string, string>;
  devicePreviewSrcs?: Record<string, string>;
  deferOpenUntilOptionsReady?: boolean;
  onOpenAgentSettings?: (target: {
    agentId: string;
    agentName: string;
    workspace: AglitWorkspace;
  }) => void;
}

type WorkspaceSectionKey = 'company' | 'organization' | 'team' | 'personal';

type WorkspaceSection = {
  key: WorkspaceSectionKey;
  label: string;
  options: readonly AglitWorkspace[];
};

type DeviceSectionKey = 'demo' | 'company' | 'organization' | 'team' | 'personal';

type DeviceSection = {
  key: DeviceSectionKey;
  label: string;
  options: readonly RemoteHeaderDeviceOption[];
};

type PendingEmployeeSelection = {
  deviceId: string;
  workspaceId: string;
  label: string;
};

const DEVICE_OFFLINE_AFTER_MS = 5 * 60 * 1000;
const EMPLOYEE_SELECTION_PENDING_TIMEOUT_MS = 6000;
const PERSONAL_DEVICE_NAME_RE =
  /^[A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,2}['’]s\s+(?:MacBook|Mac|iMac|Windows|PC|Computer|Laptop|Desktop)\b/i;
const personalEmployeeNameCache = new Map<string, string>();

const mergeCanonicalDeviceOptions = (
  devices: readonly RemoteHeaderDeviceOption[]
): RemoteHeaderDeviceOption[] => {
  const devicesById = new Map<string, RemoteHeaderDeviceOption>();

  devices.forEach(device => {
    const deviceId = typeof device.deviceId === 'string' ? device.deviceId.trim() : '';
    if (!deviceId) {
      return;
    }

    const existing = devicesById.get(deviceId);
    if (!existing) {
      devicesById.set(deviceId, { ...device, deviceId });
      return;
    }

    const managedWorkspaces = [...(existing.managedWorkspaces ?? [])];
    const workspaceKeys = new Set(
      managedWorkspaces.map(
        workspace => workspace.workspaceId?.trim() || workspace.slug?.trim() || ''
      )
    );
    for (const workspace of device.managedWorkspaces ?? []) {
      const workspaceKey = workspace.workspaceId?.trim() || workspace.slug?.trim() || '';
      if (!workspaceKey || workspaceKeys.has(workspaceKey)) {
        continue;
      }
      workspaceKeys.add(workspaceKey);
      managedWorkspaces.push(workspace);
    }

    const agentEmailBoxes = [...(existing.agentEmailBoxes ?? [])];
    const emailBoxKeys = new Set(
      agentEmailBoxes.map(
        box => box.agentId?.trim() || box.actualEmail?.trim() || box.emailAlias?.trim() || ''
      )
    );
    for (const box of device.agentEmailBoxes ?? []) {
      const boxKey = box.agentId?.trim() || box.actualEmail?.trim() || box.emailAlias?.trim() || '';
      if (!boxKey || emailBoxKeys.has(boxKey)) {
        continue;
      }
      emailBoxKeys.add(boxKey);
      agentEmailBoxes.push(box);
    }

    const existingFrameUpdatedAt = Date.parse(existing.lastDesktopFrameUpdatedAt ?? '');
    const incomingFrameUpdatedAt = Date.parse(device.lastDesktopFrameUpdatedAt ?? '');
    const shouldUseIncomingFrame =
      Number.isFinite(incomingFrameUpdatedAt) &&
      (!Number.isFinite(existingFrameUpdatedAt) || incomingFrameUpdatedAt > existingFrameUpdatedAt);

    devicesById.set(deviceId, {
      ...device,
      ...existing,
      deviceId,
      managedWorkspaces,
      agentEmailBoxes,
      tags: Array.from(new Set([...(existing.tags ?? []), ...(device.tags ?? [])])),
      ...(shouldUseIncomingFrame
        ? {
            lastDesktopFrameUrl: device.lastDesktopFrameUrl,
            lastDesktopFrameUpdatedAt: device.lastDesktopFrameUpdatedAt,
          }
        : {}),
      isHealthy: existing.isHealthy === true || device.isHealthy === true,
      lastSeen:
        Date.parse(device.lastSeen ?? '') > Date.parse(existing.lastSeen ?? '')
          ? device.lastSeen
          : existing.lastSeen,
    });
  });

  return Array.from(devicesById.values());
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
const toWorkspaceEmployeeName = (workspace: AglitWorkspace): string =>
  workspace.primaryAssistantName?.trim() || toPrimaryWorkspaceName(workspace);

const normalizeDevicePreviewSrc = (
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

const appendDevicePreviewVersionParam = (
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

const isDeviceLatestFramePreviewSrc = (src: string | null | undefined): boolean =>
  typeof src === 'string' &&
  src.includes('/session-assets/sessions/device-latest-frame/desktop/latest.png');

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
  if (isDefaultWorkspace(workspace)) {
    return 'personal';
  }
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
  if (isDefaultWorkspace(workspace)) {
    return null;
  }
  return resolveWorkspaceIconUrl(workspace.id, workspace.companyLogoUrl);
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

const isDeviceOffline = (device: RemoteHeaderDeviceOption): boolean => {
  if (device.enabled === false || device.isHealthy === false) {
    return true;
  }
  if (device.isHealthy === true || typeof device.lastSeen !== 'string') {
    return false;
  }
  const timestamp = Date.parse(device.lastSeen);
  return Number.isFinite(timestamp) && Date.now() - timestamp > DEVICE_OFFLINE_AFTER_MS;
};

const toDeviceMetaLine = (device: RemoteHeaderDeviceOption): string => {
  if (isDeviceOffline(device)) {
    const lastSeen = formatDeviceLastSeen(device.lastSeen);
    return lastSeen ? `Offline • ${lastSeen}` : 'Offline';
  }
  if (device.isHealthy === true) {
    return formatDeviceLastSeen(device.lastSeen) || 'Available now';
  }
  return formatDeviceLastSeen(device.lastSeen) || 'Status unknown';
};

const formatDeviceSpecsLine = (device: RemoteHeaderDeviceOption): string | null => {
  const parts: string[] = [];
  const osLabel =
    device.platform === 'mac'
      ? 'macOS'
      : device.platform === 'win'
        ? 'Windows'
        : isUbuntuDevice(device)
          ? 'Ubuntu'
          : 'Linux';
  const osVersion = device.specs?.osVersion?.trim();
  if (device.platform) {
    parts.push(osVersion ? `${osLabel} ${osVersion}` : osLabel);
  }
  if (device.specs?.architecture) {
    parts.push(device.specs.architecture);
  }
  return parts.length > 0 ? parts.join(' • ') : null;
};

const isUbuntuDevice = (device: RemoteHeaderDeviceOption): boolean => {
  const candidates = [
    device.specs?.osVersion,
    device.specs?.modelName,
    device.specs?.model,
    device.specs?.productName,
    device.deviceName,
    ...(device.tags ?? []),
  ];
  return candidates.some(value => typeof value === 'string' && /\bubuntu\b/i.test(value));
};

const formatDeviceHardwareLine = (device: RemoteHeaderDeviceOption): string | null => {
  const parts: string[] = [];
  if (typeof device.specs?.memoryGb === 'number' && device.specs.memoryGb > 0) {
    parts.push(`${device.specs.memoryGb} GB RAM`);
  }
  if (typeof device.specs?.storageGb === 'number' && device.specs.storageGb > 0) {
    parts.push(`${device.specs.storageGb} GB storage`);
  }
  if (typeof device.specs?.cpuCores === 'number' && device.specs.cpuCores > 0) {
    parts.push(`${device.specs.cpuCores} CPU cores`);
  }
  return parts.length > 0 ? parts.join(' • ') : null;
};

const VIRTUAL_DEVICE_MODEL_RE =
  /\b(virtual machine|vmware|virtualbox|parallels|hyper-v|qemu|utm|kvm)\b|virtualmac/i;

const sanitizeDeviceTypeLabel = (value: string | null): string | null => {
  const normalized = value?.trim();
  if (!normalized) {
    return null;
  }
  if (VIRTUAL_DEVICE_MODEL_RE.test(normalized)) {
    return null;
  }
  const sanitized = normalized
    .replace(/\s*\(virtual\)\s*/gi, ' ')
    .split(/\s*(?:[•*|]|\s+-\s+)\s*/)[0]
    ?.replace(/\s+\b(?:macOS|Windows|Ubuntu|Linux|arm64|x64|x86_64)\b.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return sanitized || null;
};

const getSanitizedDeviceSpecText = (
  device: RemoteHeaderDeviceOption,
  ...keys: string[]
): string | null => {
  const specs = device.specs as
    | (Record<string, unknown> & RemoteHeaderDeviceOption['specs'])
    | undefined;
  if (!specs) {
    return null;
  }
  for (const key of keys) {
    const value = specs[key];
    const sanitized = sanitizeDeviceTypeLabel(
      typeof value === 'string' && value.trim().length > 0 ? value : null
    );
    if (sanitized) {
      return sanitized;
    }
  }
  return null;
};

const formatDeviceTypeLine = (device: RemoteHeaderDeviceOption): string => {
  const modelLabel = getSanitizedDeviceSpecText(
    device,
    'marketingName',
    'modelName',
    'model',
    'hardwareModel',
    'productName'
  );
  if (modelLabel) {
    return modelLabel;
  }
  const cpuLabel = getSanitizedDeviceSpecText(device, 'cpuModel');
  if (cpuLabel) {
    return cpuLabel;
  }
  if (device.platform === 'mac') {
    return 'Mac';
  }
  if (device.platform === 'win') {
    return 'Windows PC';
  }
  if (device.platform === 'linux') {
    return isUbuntuDevice(device) ? 'Ubuntu' : 'Linux';
  }
  if (device.registrationType === 'shared' || device.shared) {
    return 'Shared computer';
  }
  if (device.registrationType === 'managed') {
    return 'Managed computer';
  }
  return 'Personal computer';
};

const getDeviceEmployeeEmail = (
  device: RemoteHeaderDeviceOption,
  preferredLocalPart?: string | null
): string | null => {
  const boxes = Array.isArray(device.agentEmailBoxes) ? device.agentEmailBoxes : [];
  const normalizedPreferredLocalPart = preferredLocalPart?.trim().toLowerCase() || '';
  if (normalizedPreferredLocalPart) {
    const preferredBox = boxes.find(box => {
      const emailAlias = box.emailAlias?.trim().toLowerCase() || '';
      return emailAlias === `${normalizedPreferredLocalPart}@aglit.ai`;
    });
    if (preferredBox?.emailAlias?.trim()) {
      return preferredBox.emailAlias.trim();
    }
  }
  for (const box of boxes) {
    const emailAlias = box.emailAlias?.trim();
    if (emailAlias) {
      return emailAlias;
    }
  }
  return null;
};

const getDeviceEmployeeAgentId = (
  device: RemoteHeaderDeviceOption,
  preferredLocalPart?: string | null
): string | null => {
  const boxes = Array.isArray(device.agentEmailBoxes) ? device.agentEmailBoxes : [];
  const normalizedPreferredLocalPart = preferredLocalPart?.trim().toLowerCase() || '';
  const preferredAgentId = normalizedPreferredLocalPart
    ? boxes.find(
        box => box.emailAlias?.trim().toLowerCase() === `${normalizedPreferredLocalPart}@aglit.ai`
      )?.agentId
    : null;
  if (preferredAgentId?.trim()) {
    return preferredAgentId.trim();
  }
  for (const box of boxes) {
    const agentId = box.agentId?.trim();
    if (agentId) {
      return agentId;
    }
  }
  return null;
};

const toEmployeeNameFromDevice = (device: RemoteHeaderDeviceOption): string => {
  const normalizedName = device.deviceName.trim();
  if (!normalizedName) {
    return toFallbackDeviceLabel(device.deviceId);
  }
  if (
    device.registrationType === 'personal' &&
    device.shared !== true &&
    PERSONAL_DEVICE_NAME_RE.test(normalizedName)
  ) {
    const seedSource = device.deviceId || normalizedName;
    const cachedName = personalEmployeeNameCache.get(seedSource);
    if (cachedName) {
      return cachedName;
    }
    const faker = new Faker({ locale: [en] });
    let seed = 0;
    for (let index = 0; index < seedSource.length; index += 1) {
      seed = (seed * 31 + seedSource.charCodeAt(index)) >>> 0;
    }
    faker.seed(seed || 1);
    const generatedName = faker.person.fullName();
    personalEmployeeNameCache.set(seedSource, generatedName);
    return generatedName;
  }
  return (
    normalizedName.replace(/\s+(mac|windows|linux|computer|pc)$/i, '').trim() || normalizedName
  );
};

const toEmailLocalPart = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/['']/g, '')
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .replace(/\.+/g, '.');

const isManagedWorkspaceDevice = (device: RemoteHeaderDeviceOption): boolean => {
  return Array.isArray(device.managedWorkspaces) && device.managedWorkspaces.length > 0;
};

const getDeviceTooltip = (
  device: RemoteHeaderDeviceOption,
  email?: string,
  description?: string,
  accessLine?: string | null
): string => {
  return [
    formatDeviceTypeLine(device),
    email?.trim() || null,
    accessLine?.trim() || null,
    description?.trim() || null,
    toDeviceMetaLine(device),
    formatDeviceSpecsLine(device),
    formatDeviceHardwareLine(device),
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');
};

const getDeviceSectionKey = (device: RemoteHeaderDeviceOption): DeviceSectionKey => {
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

const canDeleteDevice = (device: RemoteHeaderDeviceOption): boolean =>
  device.registrationType === 'personal' || (!device.registrationType && device.shared !== true);

const getManagedWorkspaceEntry = (
  device: RemoteHeaderDeviceOption | undefined,
  workspace: AglitWorkspace
): NonNullable<RemoteHeaderDeviceOption['managedWorkspaces']>[number] | null => {
  const managedWorkspaces = Array.isArray(device?.managedWorkspaces)
    ? device.managedWorkspaces
    : [];
  if (managedWorkspaces.length === 0) {
    return null;
  }

  const workspaceId = workspace.id.trim().toLowerCase();
  const slug = workspace.slug?.trim().toLowerCase() || '';

  return (
    managedWorkspaces.find(entry => {
      const managedWorkspaceId = entry.workspaceId?.trim().toLowerCase() || '';
      const managedSlug = entry.slug?.trim().toLowerCase() || '';
      return (
        (managedWorkspaceId && managedWorkspaceId === workspaceId) ||
        (managedSlug && slug && managedSlug === slug)
      );
    }) ?? null
  );
};

const isWorkspaceCompatibleWithDevice = (
  workspace: AglitWorkspace,
  device: RemoteHeaderDeviceOption | undefined
): boolean => {
  const managedWorkspaces = Array.isArray(device?.managedWorkspaces)
    ? device.managedWorkspaces
    : [];
  if (managedWorkspaces.length === 0) {
    return true;
  }

  return getManagedWorkspaceEntry(device, workspace) !== null;
};

const DevicePlatformBrandIcon = ({
  platform,
  className,
}: {
  platform?: 'mac' | 'win' | 'linux';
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

const getDeviceHealthClasses = (
  isHealthy: boolean | undefined
): {
  icon: string;
  ring: string;
} => {
  if (isHealthy === true) {
    return {
      icon: 'text-emerald-300',
      ring: 'ring-emerald-300/25',
    };
  }
  if (isHealthy === false) {
    return {
      icon: 'text-neutral-500',
      ring: 'ring-neutral-300/80',
    };
  }
  return {
    icon: 'text-neutral-500',
    ring: 'ring-neutral-300/80',
  };
};

const getDeviceIconClasses = (device: RemoteHeaderDeviceOption): string => {
  if (isDeviceOffline(device)) {
    return 'text-neutral-500';
  }
  return 'text-neutral-800';
};

const getEmployeeOptionHref = (deviceId: string, workspaceId: string): string => {
  const currentPath =
    typeof window !== 'undefined' && typeof window.location?.pathname === 'string'
      ? window.location.pathname
      : '';
  return buildRemoteAccessViewPath(deviceId, workspaceId, {
    page: currentPath.includes('/tasks') ? 'tasks' : 'new-chat',
  });
};

const shouldHandleEmployeeOptionClickInApp = (event: MouseEvent<HTMLAnchorElement>): boolean => {
  if (event.defaultPrevented || event.button !== 0) {
    return false;
  }
  return !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
};

export const RemoteWorkspaceDeviceSelector = memo(function RemoteWorkspaceDeviceSelector({
  devices,
  selectedDeviceId,
  onRefreshDevices,
  onSelectDevice,
  onDeleteDevice,
  workspaces,
  selectedWorkspaceId,
  onSelectWorkspace,
  onSelectDeviceWorkspace,
  onRefresh,
  refreshing = false,
  flattenWorkspaces = false,
  workspaceDeviceLabels,
  workspaceDeviceDescriptions,
  workspaceDeviceEmails,
  devicePreviewSrcs,
  deferOpenUntilOptionsReady = false,
  onOpenAgentSettings,
}: RemoteWorkspaceDeviceSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [activePanel, setActivePanel] = useState<'device' | 'workspace'>('device');
  const [deviceStepCompleted, setDeviceStepCompleted] = useState(false);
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

  const deviceSections = useMemo<DeviceSection[]>(() => {
    const definitions: Array<Pick<DeviceSection, 'key' | 'label'>> = [
      { key: 'demo', label: 'Demo' },
      { key: 'company', label: 'Company' },
      { key: 'organization', label: 'Org' },
      { key: 'team', label: 'Team ID' },
      { key: 'personal', label: 'Personal' },
    ];
    return definitions
      .map(definition => ({
        ...definition,
        options: normalizedDevices.filter(device => getDeviceSectionKey(device) === definition.key),
      }))
      .filter(section => section.options.length > 0);
  }, [normalizedDevices]);

  const selectedDevice =
    normalizedDevices.find(device => device.deviceId === selectedDeviceId) ??
    (!selectedDeviceId ? normalizedDevices[0] : undefined);
  const selectedDeviceNameLoading = Boolean(selectedDeviceId && !selectedDevice);
  const compatibleWorkspaces = useMemo(
    () =>
      workspaces.filter(workspace => isWorkspaceCompatibleWithDevice(workspace, selectedDevice)),
    [selectedDevice, workspaces]
  );

  const sections = useMemo<WorkspaceSection[]>(() => {
    const definitions: Array<Pick<WorkspaceSection, 'key' | 'label'>> = [
      { key: 'company', label: 'Company' },
      { key: 'organization', label: 'Org' },
      { key: 'team', label: 'Team ID' },
      { key: 'personal', label: 'Personal' },
    ];

    return definitions
      .map(definition => ({
        ...definition,
        options: compatibleWorkspaces.filter(
          workspace => getWorkspaceSectionKey(workspace) === definition.key
        ),
      }))
      .filter(section => section.options.length > 0);
  }, [compatibleWorkspaces]);

  const toDeviceLabel = (device: RemoteHeaderDeviceOption): string =>
    typeof device.deviceName === 'string' && device.deviceName.trim().length > 0
      ? device.deviceName
      : toFallbackDeviceLabel(device.deviceId);
  const selectedDeviceLabel = selectedDevice ? toDeviceLabel(selectedDevice) : 'Loading computer';
  const selectedWorkspace =
    compatibleWorkspaces.find(workspace => workspace.id === selectedWorkspaceId) ??
    compatibleWorkspaces[0] ??
    workspaces[0];
  const selectedWorkspaceIconSrc = selectedWorkspace
    ? resolveWorkspaceIconSrc(selectedWorkspace)
    : null;
  const selectedWorkspaceIsPersonal = selectedWorkspace
    ? isDefaultWorkspace(selectedWorkspace)
    : false;
  const shouldRequireDeviceStep = normalizedDevices.length > 1;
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
      const workspace =
        (device.deviceId === selectedDeviceId
          ? optionWorkspaces.find(candidate => candidate.id === selectedWorkspaceId)
          : undefined) ?? optionWorkspaces[0];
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
          workspaceChoices: optionWorkspaces,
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
    selectedWorkspaceId,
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
    visibleFlattenedWorkspaceOptions.reduce((sections, option) => {
      const team = option.device.employeeTeam;
      const key = team?.id ?? 'other';
      const section = sections.get(key) ?? { label: team?.name ?? 'Other', options: [] };
      section.options.push(option);
      sections.set(key, section);
      return sections;
    }, new Map<string, { label: string; options: typeof visibleFlattenedWorkspaceOptions }>() )
      .values()
  ).sort((a, b) => a.label.localeCompare(b.label)).map(section => ({ ...section, options: [...section.options].sort((a, b) =>
    Number(b.device.employeeTeam?.role === 'Manager') - Number(a.device.employeeTeam?.role === 'Manager')
  ) }));
  const exactFlattenedSelectedOption = visibleFlattenedWorkspaceOptions.find(
    option =>
      option.workspace.id === selectedWorkspace?.id &&
      option.device.deviceId === selectedDevice?.deviceId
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
    : selectedLabel;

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
        current?.deviceId === nextSelection.deviceId &&
        current.workspaceId === nextSelection.workspaceId
          ? null
          : current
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
      !pendingEmployeeSelection ||
      selectedDevice?.deviceId !== pendingEmployeeSelection.deviceId ||
      selectedWorkspace?.id !== pendingEmployeeSelection.workspaceId
    ) {
      return;
    }
    beginPendingEmployeeSelection(null);
  }, [pendingEmployeeSelection, selectedDevice?.deviceId, selectedWorkspace?.id]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const nextDeviceStepCompleted = !shouldRequireDeviceStep;
    setDeviceStepCompleted(nextDeviceStepCompleted);
    setActivePanel(nextDeviceStepCompleted ? 'workspace' : 'device');
  }, [isOpen, shouldRequireDeviceStep]);

  if (
    !selectedDevice &&
    !selectedWorkspace &&
    !(flattenWorkspaces && visibleFlattenedWorkspaceOptions.length > 0)
  ) {
    return null;
  }

  if (flattenWorkspaces) {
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
          className={`relative flex min-h-12 w-full min-w-0 items-center gap-2 overflow-hidden rounded-full border border-white/70 bg-white/90 px-4 py-1.5 text-left text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_2px_8px_rgba(0,0,0,0.06)] backdrop-blur-xl backdrop-saturate-150 transition duration-200 supports-[backdrop-filter]:bg-white/65 hover:border-white/90 hover:bg-white/85 focus:outline-none focus-visible:border-neutral-500 focus-visible:ring-2 focus-visible:ring-neutral-900/20 ${
            pendingEmployeeSelection ? 'border-neutral-400 bg-neutral-50 shadow-md' : ''
          }`}
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          aria-label="Select employee"
          title={selectedTooltip}
        >
          {pendingEmployeeSelection ? (
            <span className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-neutral-200">
              <span className="block h-full w-1/2 animate-[employee-selector-progress_1.1s_ease-in-out_infinite] bg-neutral-900" />
            </span>
          ) : null}
          <span className="min-w-0 flex-1" aria-live="polite">
            <span className="block text-[10px] font-medium leading-none text-neutral-500">
              Employee
            </span>
            <span className="flex min-w-0 items-center gap-1.5">
              {selectedDeviceNameLoading || openingSelectorRefresh || pendingEmployeeSelection ? (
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
            className={`absolute left-0 top-[calc(100%+0.6rem)] z-[1000] max-h-[min(30rem,calc(100vh-7rem))] w-[24rem] max-w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-[24px] border border-white/80 bg-white/95 p-2 text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_16px_40px_rgba(0,0,0,0.12)] backdrop-blur-xl backdrop-saturate-150 supports-[backdrop-filter]:bg-white/80 max-sm:left-2 max-sm:right-2 max-sm:top-20 max-sm:w-auto max-sm:max-w-none ${isOpen ? 'flex max-sm:fixed' : 'hidden'}`}
          >
            <div className="min-h-0 overflow-y-auto overscroll-contain pb-1 pr-1">
              {employeeSections.map(section => (
                <section key={section.label} aria-label={section.label} className="space-y-1">
                  <h3 className="px-3 pb-1 pt-3 text-xs font-semibold text-neutral-500">
                    {section.label}
                  </h3>
                  {section.options.map(option => {
                    const workspace = option.workspace;
                    const device = option.device;
                    const isSelected =
                      workspace.id === selectedWorkspace?.id &&
                      device.deviceId === selectedDevice?.deviceId;
                    const isPendingSelection =
                      pendingEmployeeSelection?.workspaceId === workspace.id &&
                      pendingEmployeeSelection.deviceId === device.deviceId;
                    const metaLine = option.description.trim();
                    const deviceWorkspaceId = workspace.id || selectedWorkspaceId;
                    const rawDevicePreviewSrc =
                      devicePreviewSrcs?.[device.deviceId] ||
                      device.lastDesktopFrameUrl;
                    const normalizedDevicePreviewSrc =
                      typeof rawDevicePreviewSrc === 'string' &&
                      rawDevicePreviewSrc.trim().length > 0
                        ? normalizeDevicePreviewSrc(rawDevicePreviewSrc, {
                            deviceId: device.deviceId,
                            workspaceId: deviceWorkspaceId,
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
                    const deviceTypeLine = [formatDeviceTypeLine(device),
                      ...(device.attachedDevices ?? []).map(attached => attached.displayName),
                    ].filter(Boolean).join(' · ');
                    const tooltip = getDeviceTooltip(device, option.email, metaLine);
                    const isDeletable = canDeleteDevice(device);
                    const href = getEmployeeOptionHref(device.deviceId, workspace.id);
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
                              workspaceId: workspace.id,
                              label: option.label,
                            });
                            if (onSelectDeviceWorkspace) {
                              onSelectDeviceWorkspace(device.deviceId, workspace.id);
                            } else {
                              onSelectDevice(device.deviceId);
                              onSelectWorkspace(workspace.id);
                            }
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
                          <span className="inline-flex h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-neutral-200 bg-neutral-100 text-neutral-800">
                            {hasDevicePreviewSrc && visibleDevicePreviewSrc ? (
                              <SecureImage
                                src={visibleDevicePreviewSrc}
                                alt=""
                                className="h-full w-full object-cover"
                                draggable={false}
                                fallback={
                                  <DevicePlatformBrandIcon
                                    platform={device.platform}
                                    className="h-5 w-5 text-neutral-500"
                                  />
                                }
                                onError={() => {
                                  setFailedDevicePreviewKeys(current => {
                                    if (current.has(devicePreviewFailureKey)) {
                                      return current;
                                    }
                                    const next = new Set(current);
                                    next.add(devicePreviewFailureKey);
                                    return next;
                                  });
                                }}
                              />
                            ) : (
                              <DevicePlatformBrandIcon
                                platform={device.platform}
                                className="h-5 w-5 text-neutral-500"
                              />
                            )}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-semibold text-neutral-950">
                              {isPendingSelection ? `Contacting ${option.label}...` : <>
                                {option.label}{device.employeeTeam ? <span className="text-xs font-normal"> ({device.employeeTeam.role})</span> : null}
                              </>}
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
                              });
                            }}
                            className={`absolute top-1/2 z-10 inline-grid h-8 w-8 -translate-y-1/2 place-items-center rounded-[10px] text-neutral-500 transition hover:bg-neutral-200 hover:text-neutral-950 focus:bg-neutral-200 focus:text-neutral-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20 ${
                              onDeleteDevice && isDeletable ? 'right-11' : 'right-2'
                            }`}
                          >
                            <Settings size={14} aria-hidden="true" />
                          </button>
                        ) : null}
                        {option.workspaceChoices.length > 1 ? (
                          <div
                            className="flex flex-wrap gap-1 px-3 pb-2"
                            aria-label={`${option.label} workspaces`}
                          >
                            {option.workspaceChoices.map(choice => (
                              <button
                                key={choice.id}
                                type="button"
                                className={`rounded-full border px-2 py-1 text-[10px] font-medium transition ${
                                  choice.id === workspace.id
                                    ? 'border-neutral-400 bg-neutral-100 text-neutral-900'
                                    : 'border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300 hover:text-neutral-900'
                                }`}
                                onClick={() => {
                                  beginPendingEmployeeSelection({
                                    deviceId: device.deviceId,
                                    workspaceId: choice.id,
                                    label: option.label,
                                  });
                                  if (onSelectDeviceWorkspace) {
                                    onSelectDeviceWorkspace(device.deviceId, choice.id);
                                  } else {
                                    onSelectDevice(device.deviceId);
                                    onSelectWorkspace(choice.id);
                                  }
                                  setIsOpen(false);
                                }}
                              >
                                {toPrimaryWorkspaceName(choice)}
                              </button>
                            ))}
                          </div>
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

  return (
    <div ref={containerRef} className="relative w-full max-w-[18rem] shrink-0">
      <button
        type="button"
        onClick={() => {
          const nextOpen = !isOpen;
          setIsOpen(nextOpen);
        }}
        className="flex w-full items-center gap-2 rounded-[18px] border border-neutral-200 bg-white px-3 py-2 text-left shadow-sm transition hover:border-neutral-300 hover:bg-white focus:outline-none focus-visible:border-neutral-300 focus-visible:ring-2 focus-visible:ring-neutral-900/10"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label="Select computer and workspace"
      >
        {selectedWorkspaceIconSrc ? (
          <img
            src={selectedWorkspaceIconSrc}
            alt=""
            className="h-[18px] w-[18px] shrink-0 rounded object-contain"
          />
        ) : selectedWorkspaceIsPersonal ? (
          <User
            size={18}
            className="h-[18px] w-[18px] shrink-0 text-neutral-800"
            aria-hidden="true"
          />
        ) : (
          <DefaultWorkspaceIcon className="h-[18px] w-[18px] shrink-0 bg-white" />
        )}
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            {selectedDeviceNameLoading ? (
              <RefreshCw size={11} className="shrink-0 animate-spin text-neutral-700" />
            ) : null}
            <span className="block truncate text-[11px] font-semibold leading-[1.2] text-neutral-950">
              {selectedDeviceLabel}
            </span>
          </span>
          <span className="mt-0.5 block truncate text-[9px] font-semibold uppercase tracking-[0.1em] text-neutral-500">
            {selectedWorkspace ? toPrimaryWorkspaceName(selectedWorkspace) : 'Workspace'}
          </span>
        </span>
        <ChevronDown
          size={15}
          className={`shrink-0 text-neutral-600 transition ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {isOpen ? (
        <div className="absolute right-0 top-[calc(100%+0.6rem)] z-[1000] flex max-h-[min(30rem,calc(100vh-7rem))] w-[24rem] max-w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-[20px] border border-neutral-200 bg-white p-2 text-neutral-950 shadow-xl">
          <div className="relative px-2 pb-2 pt-1">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-neutral-500">
                <button
                  type="button"
                  onClick={() => setActivePanel('device')}
                  className={`rounded-full px-2 py-1 transition ${
                    activePanel === 'device'
                      ? 'bg-neutral-100 text-neutral-950'
                      : 'text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900'
                  }`}
                >
                  Computer
                </button>
                <ChevronRight size={12} className="text-neutral-400" />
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
                      ? 'bg-neutral-100 text-neutral-950'
                      : deviceStepCompleted
                        ? 'text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900'
                        : 'cursor-not-allowed text-neutral-400'
                  }`}
                >
                  Workspace
                </button>
              </div>
              {onRefresh ? (
                <button
                  type="button"
                  onClick={() => {
                    void onRefreshDevices?.();
                    void onRefresh();
                  }}
                  disabled={refreshing}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-950 disabled:cursor-wait disabled:opacity-70"
                  aria-label="Refresh remote workspaces"
                >
                  <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
                  Refresh
                </button>
              ) : null}
            </div>
            <p className="mt-2 text-[11px] leading-4 text-neutral-500">
              {activePanel === 'device'
                ? 'Choose the computer for this remote session first.'
                : 'Choose the workspace for the selected computer.'}
            </p>
          </div>
          <div className="relative min-h-0 overflow-y-auto overscroll-contain pr-1">
            {activePanel === 'device' && normalizedDevices.length > 0 ? (
              <section className="pb-2">
                {deviceSections.map(section => (
                  <div key={section.key} className="pb-2 last:pb-0">
                    <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-neutral-500">
                      {section.label}
                    </div>
                    <div className="space-y-1">
                      {section.options.map(device => {
                        const isSelected = device.deviceId === selectedDevice?.deviceId;
                        const healthClasses = getDeviceHealthClasses(device.isHealthy);
                        const isDeletable = canDeleteDevice(device);
                        const iconClasses = getDeviceIconClasses(device);
                        return (
                          <div key={device.deviceId} className="group relative">
                            <button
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
                              className={`flex w-full items-center gap-3 rounded-[14px] border py-2.5 pl-3 text-left shadow-[inset_0_1px_0_rgba(148,163,184,0.06)] transition ${
                                isSelected
                                  ? 'border-neutral-300 bg-neutral-100'
                                  : 'border-neutral-200 bg-white hover:border-neutral-300 hover:bg-neutral-50'
                              } ${onDeleteDevice && isDeletable ? 'pr-12' : 'pr-3'}`}
                            >
                              <span
                                className={`inline-grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-white ring-1 ${healthClasses.ring}`}
                              >
                                <DevicePlatformBrandIcon
                                  platform={device.platform}
                                  className={`h-[18px] w-[18px] ${iconClasses}`}
                                />
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="flex items-center justify-between gap-2">
                                  <span className="truncate text-[12px] font-semibold text-neutral-950">
                                    {toDeviceLabel(device)}
                                  </span>
                                  <span
                                    aria-hidden="true"
                                    className={`h-2.5 w-2.5 shrink-0 rounded-full ${healthClasses.icon.replace('text-', 'bg-')}`}
                                  />
                                </span>
                                {formatDeviceSpecsLine(device) ? (
                                  <span className="mt-0.5 block truncate text-[10px] text-neutral-600">
                                    {formatDeviceSpecsLine(device)}
                                  </span>
                                ) : null}
                                {formatDeviceHardwareLine(device) ? (
                                  <span className="mt-0.5 flex items-center gap-2 text-[10px] text-neutral-500">
                                    {typeof device.specs?.memoryGb === 'number' ? (
                                      <span className="inline-flex min-w-0 items-center gap-1 truncate">
                                        <MemoryStick
                                          size={12}
                                          className="shrink-0 text-neutral-500"
                                        />
                                        <span className="truncate">{device.specs.memoryGb} GB</span>
                                      </span>
                                    ) : null}
                                    {typeof device.specs?.storageGb === 'number' ? (
                                      <span className="inline-flex min-w-0 items-center gap-1 truncate">
                                        <HardDrive
                                          size={12}
                                          className="shrink-0 text-neutral-500"
                                        />
                                        <span className="truncate">
                                          {device.specs.storageGb} GB
                                        </span>
                                      </span>
                                    ) : null}
                                    {typeof device.specs?.cpuCores === 'number' ? (
                                      <span className="inline-flex min-w-0 items-center gap-1 truncate">
                                        <Cpu size={12} className="shrink-0 text-neutral-500" />
                                        <span className="truncate">
                                          {device.specs.cpuCores} cores
                                        </span>
                                      </span>
                                    ) : null}
                                  </span>
                                ) : null}
                                <span className="block truncate text-[11px] text-neutral-500">
                                  {toDeviceMetaLine(device)}
                                </span>
                              </span>
                              <span className="flex shrink-0 items-center gap-2">
                                {isSelected ? (
                                  <Check size={15} className="shrink-0 text-neutral-950" />
                                ) : null}
                              </span>
                            </button>
                            {onDeleteDevice && isDeletable ? (
                              <button
                                type="button"
                                onClick={event => {
                                  event.stopPropagation();
                                  void onDeleteDevice(device.deviceId);
                                }}
                                className="absolute right-2 top-1/2 inline-grid h-7 w-7 -translate-y-1/2 place-items-center rounded-[8px] text-neutral-400 opacity-0 transition hover:bg-rose-50 hover:text-rose-600 focus:bg-rose-50 focus:text-rose-600 focus:opacity-100 focus:outline-none group-hover:opacity-100"
                                aria-label={`Remove ${toDeviceLabel(device)}`}
                                title={`Remove ${toDeviceLabel(device)}`}
                              >
                                <Trash2 size={14} aria-hidden="true" />
                              </button>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </section>
            ) : null}
            {activePanel === 'workspace'
              ? sections.map(section => (
                  <section key={section.key} className="pb-2 last:pb-0">
                    <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-neutral-500">
                      {section.label}
                    </div>
                    <div className="space-y-1">
                      {section.options.map(workspace => {
                        const isSelected = workspace.id === selectedWorkspace?.id;
                        const isPersonalWorkspace = isDefaultWorkspace(workspace);
                        const workspaceIconSrc = resolveWorkspaceIconSrc(workspace);
                        return (
                          <div key={workspace.id} className="group relative">
                            <button
                              type="button"
                              onClick={() => {
                                onSelectWorkspace(workspace.id);
                                setIsOpen(false);
                              }}
                              className={`flex w-full items-center gap-3 rounded-[14px] border py-2.5 pl-3 text-left shadow-[inset_0_1px_0_rgba(148,163,184,0.06)] transition ${
                                isSelected
                                  ? 'border-neutral-300 bg-neutral-100'
                                  : 'border-neutral-200 bg-white hover:border-neutral-300 hover:bg-neutral-50'
                              } ${onOpenAgentSettings ? 'pr-12' : 'pr-3'}`}
                            >
                              {workspaceIconSrc ? (
                                <img
                                  src={workspaceIconSrc}
                                  alt=""
                                  className="h-5 w-5 shrink-0 rounded object-contain"
                                />
                              ) : isPersonalWorkspace ? (
                                <User
                                  size={20}
                                  className="h-5 w-5 shrink-0 text-neutral-800"
                                  aria-hidden="true"
                                />
                              ) : (
                                <DefaultWorkspaceIcon className="h-5 w-5 shrink-0 bg-white" />
                              )}
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-[10px] font-semibold uppercase tracking-[0.16em] text-neutral-500">
                                  {toWorkspaceScopeLine(workspace) ??
                                    getWorkspaceScopeFallback(workspace)}
                                </span>
                                <span className="block truncate text-[13px] font-semibold text-neutral-950">
                                  {toPrimaryWorkspaceName(workspace)}
                                </span>
                              </span>
                              {isSelected ? (
                                <Check size={16} className="shrink-0 text-neutral-950" />
                              ) : null}
                            </button>
                            {onOpenAgentSettings ? (
                              <button
                                type="button"
                                onClick={event => {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  setIsOpen(false);
                                  onOpenAgentSettings({
                                    agentId: workspace.primaryAssistantAgentId,
                                    agentName: toWorkspaceEmployeeName(workspace),
                                    workspace,
                                  });
                                }}
                                className="absolute right-2 top-1/2 z-10 inline-grid h-8 w-8 -translate-y-1/2 place-items-center rounded-[10px] text-neutral-500 transition hover:bg-neutral-200 hover:text-neutral-950 focus:bg-neutral-200 focus:text-neutral-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20"
                                aria-label={`Agent settings for ${toWorkspaceEmployeeName(workspace)}`}
                                title={`Agent settings for ${toWorkspaceEmployeeName(workspace)}`}
                              >
                                <Settings size={14} aria-hidden="true" />
                              </button>
                            ) : null}
                          </div>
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
});
