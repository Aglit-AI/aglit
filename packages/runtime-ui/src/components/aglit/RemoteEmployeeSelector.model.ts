import type { AglitWorkspace } from '@/components/aglit/aglitWorkspaceModel';
import { isDeviceLatestFrameRequest } from '@/components/shared/deviceLatestFrame';

import { Faker, en } from '@faker-js/faker';

import type { RemoteHeaderDeviceOption } from './RemoteDeviceSelector';

const DEVICE_OFFLINE_AFTER_MS = 5 * 60 * 1000;
const PERSONAL_DEVICE_NAME_RE =
  /^[A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,2}['’]s\s+(?:MacBook|Mac|iMac|Windows|PC|Computer|Laptop|Desktop)\b/i;
const personalEmployeeNameCache = new Map<string, string>();

export const mergeCanonicalDeviceOptions = (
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

export const toPrimaryWorkspaceName = (workspace: AglitWorkspace): string => workspace.label;
export const toWorkspaceEmployeeName = (workspace: AglitWorkspace): string =>
  workspace.primaryAssistantName?.trim() || toPrimaryWorkspaceName(workspace);

export const isDeviceLatestFramePreviewSrc = (src: string | null | undefined): boolean =>
  typeof src === 'string' && isDeviceLatestFrameRequest(src);

export const toFallbackDeviceLabel = (deviceId?: string): string => {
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

export const formatDeviceTypeLine = (device: RemoteHeaderDeviceOption): string => {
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

export const getDeviceEmployeeEmail = (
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

export const getDeviceEmployeeAgentId = (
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

export const toEmployeeNameFromDevice = (device: RemoteHeaderDeviceOption): string => {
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

export const toEmailLocalPart = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/['']/g, '')
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .replace(/\.+/g, '.');

export const isManagedWorkspaceDevice = (device: RemoteHeaderDeviceOption): boolean => {
  return Array.isArray(device.managedWorkspaces) && device.managedWorkspaces.length > 0;
};

export const getDeviceTooltip = (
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

export const canDeleteDevice = (device: RemoteHeaderDeviceOption): boolean =>
  device.registrationType === 'personal' || (!device.registrationType && device.shared !== true);

export const getManagedWorkspaceEntry = (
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

export const isWorkspaceCompatibleWithDevice = (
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
