import { isDeviceLatestFrameRequest } from '@/components/shared/deviceLatestFrame';


import type { RemoteHeaderDeviceOption } from './RemoteDeviceSelector';
import { isDeviceLiveReachable } from '../../utils/deviceReachability';

const DEVICE_OFFLINE_AFTER_MS = 5 * 60 * 1000;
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

    const agentEmailBoxes = [...(existing.agentEmailBoxes ?? [])];
    const emailBoxKeys = new Set(
      agentEmailBoxes.map(
        box => box.employeeId?.trim() || box.actualEmail?.trim() || box.emailAlias?.trim() || ''
      )
    );
    for (const box of device.agentEmailBoxes ?? []) {
      const boxKey = box.employeeId?.trim() || box.actualEmail?.trim() || box.emailAlias?.trim() || '';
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

export const isDeviceOffline = (device: RemoteHeaderDeviceOption): boolean => {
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

export const disabledAccessMessage = (name: string): string =>
  `Remote access is disabled for ${name.trim() || 'this computer'}.`;

export const toDeviceMetaLine = (device: RemoteHeaderDeviceOption): string => {
  if (device.accountSignedOutAt && isDeviceOffline(device)) return `Signed out — sign in on ${device.deviceName}`;
  if (device.enabled === false) return disabledAccessMessage(device.deviceName);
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

export const formatDeviceTypeLine = (device: RemoteHeaderDeviceOption): string => {
  if (device.specs?.modelName) {
    return device.specs.modelName;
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
      return emailAlias === [normalizedPreferredLocalPart, 'aglit.ai'].join('@');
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

export const getDeviceEmployeeEmployeeId = (
  device: RemoteHeaderDeviceOption,
  _preferredLocalPart?: string | null
): string | null => {
  const boxes = Array.isArray(device.agentEmailBoxes) ? device.agentEmailBoxes : [];
  const candidates = Array.from(new Set(boxes.map(box=>box.employeeId?.trim()).filter((id):id is string=>Boolean(id))));
  if (candidates.length === 1) return candidates[0];
  return null;
};

/** Registration carries the current employee profile name; UI never renames it. */
export const toEmployeeNameFromDevice = (device: RemoteHeaderDeviceOption): string =>
  device.deviceName.trim();

export const toEmailLocalPart = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/['']/g, '')
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .replace(/\.+/g, '.');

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

// Availability is decided by the canonical owner-authorized tool, never a registration label.
export const canDeleteDevice = (_device: RemoteHeaderDeviceOption): boolean => true;
