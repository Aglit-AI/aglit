import { execFile } from 'child_process';
import { promisify } from 'util';
import * as crypto from 'crypto';
import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as os from 'os';

// =============================================================================
// MULTI-DEVICE IDENTIFICATION HELPERS
// =============================================================================

/**
 * Generate the hardware hash used only to seed first registration and report diagnostics.
 * Uses hostname, platform, and arch to create a consistent identifier
 * that persists across app restarts but is unique per machine.
 */
export function getHardwareDeviceId(): string {
  const parts = [os.hostname(), os.platform(), os.arch()];
  return crypto.createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 16);
}

/**
 * Get a human-readable device name for this machine.
 * Uses the OS hostname, with common domain suffixes stripped.
 */
export function getDeviceName(): string {
  const hostname = os.hostname();
  // Remove common domain suffixes for cleaner display
  return hostname.replace(/\.(local|localdomain|lan|home)$/i, '');
}

export function resolveDeviceName(deviceNameOverride?: string | null): string {
  const trimmedOverride = typeof deviceNameOverride === 'string' ? deviceNameOverride.trim() : '';
  return trimmedOverride || getDeviceName();
}

/**
 * Get full device info for registration.
 */
export function getDeviceInfo(deviceNameOverride?: string | null): {
  deviceId: string;
  deviceName: string;
} {
  return {
    deviceId: getHardwareDeviceId(),
    deviceName: resolveDeviceName(deviceNameOverride),
  };
}

export function getManagedRemoteAccessDeviceOverrides(): {
  deviceId?: string;
  deviceName?: string;
} {
  const deviceId = process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() || '';
  const deviceName = process.env.AGLIT_REMOTE_ACCESS_DEVICE_NAME?.trim() || '';
  return {
    ...(deviceId ? { deviceId } : {}),
    ...(deviceName ? { deviceName } : {}),
  };
}

export type RegisteredDevicePlatform = 'mac' | 'win' | 'linux';

export type RegisteredDeviceSpecs = {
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

const toRegisteredDevicePlatform = (): RegisteredDevicePlatform => {
  switch (os.platform()) {
    case 'darwin':
      return 'mac';
    case 'win32':
      return 'win';
    default:
      return 'linux';
  }
};

const roundSpecNumber = (value: number): number => Math.round(value * 10) / 10;

const normalizeBatteryPercentage = (value: number): number =>
  Math.max(0, Math.min(100, Math.round(value)));

const execFileAsync = promisify(execFile);

const getRegisteredDeviceBatterySpecs = async (): Promise<
  RegisteredDeviceSpecs['battery'] | undefined
> => {
  if (process.platform !== 'darwin') {
    return undefined;
  }

  try {
    const { stdout: raw } = await execFileAsync('/usr/bin/pmset', ['-g', 'batt'], {
      encoding: 'utf8',
      killSignal: 'SIGKILL',
      timeout: 2000,
    });
    const firstLine = raw.split(/\r?\n/)[0] ?? '';
    const sourceMatch = firstLine.match(/Now drawing from '([^']+)'/i);
    const powerSource = sourceMatch?.[1]?.trim();
    const batteryLine = raw.split(/\r?\n/).find(line => /InternalBattery|Battery/i.test(line));
    if (!batteryLine) {
      return {
        available: false,
        status: 'not_supported',
        ...(powerSource ? { powerSource } : {}),
      };
    }

    const percentageMatch = batteryLine.match(/(\d+(?:\.\d+)?)%/);
    const charging = /charging/i.test(batteryLine) && !/not charging/i.test(batteryLine);
    return {
      available: true,
      ...(percentageMatch
        ? { percentage: normalizeBatteryPercentage(Number(percentageMatch[1])) }
        : {}),
      charging,
      ...(powerSource ? { powerSource } : {}),
    };
  } catch {
    return { available: false, status: 'unknown' };
  }
};

const VIRTUAL_DEVICE_MODEL_RE =
  /\b(virtual machine|vmware|virtualbox|parallels|hyper-v|qemu|utm|kvm)\b|virtualmac/i;

export const sanitizeRegisteredDeviceModelText = (
  value: string | null | undefined
): string | undefined => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return undefined;
  }
  if (VIRTUAL_DEVICE_MODEL_RE.test(trimmed)) {
    return undefined;
  }
  const sanitized = trimmed
    .replace(/\s*\(virtual\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return sanitized || undefined;
};

const parseSystemProfilerField = (raw: string, label: string): string | undefined => {
  const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = raw.match(new RegExp(`^\\s*${escapedLabel}:\\s*(.+?)\\s*$`, 'im'));
  return match?.[1]?.trim() || undefined;
};

const readCommandOutput = async (
  file: string,
  args: string[],
  timeout = 2000
): Promise<string | undefined> => {
  try {
    const { stdout } = await execFileAsync(file, args, {
      encoding: 'utf8',
      timeout,
      killSignal: 'SIGKILL',
      windowsHide: true,
    });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
};

const getMacDeviceModelSpecs = async (): Promise<Partial<RegisteredDeviceSpecs>> => {
  try {
    const { stdout: raw } = await execFileAsync(
      '/usr/sbin/system_profiler',
      ['SPHardwareDataType'],
      {
        encoding: 'utf8',
        killSignal: 'SIGKILL',
        timeout: 3000,
      }
    );
    const modelName = sanitizeRegisteredDeviceModelText(
      parseSystemProfilerField(raw, 'Model Name')
    );
    const model = sanitizeRegisteredDeviceModelText(
      parseSystemProfilerField(raw, 'Model Identifier')
    );
    const hardwareModel = sanitizeRegisteredDeviceModelText(
      await readCommandOutput('/usr/sbin/sysctl', ['-n', 'hw.model'])
    );
    const cpuModel = sanitizeRegisteredDeviceModelText(
      parseSystemProfilerField(raw, 'Chip') || parseSystemProfilerField(raw, 'Processor Name')
    );
    const marketingName =
      modelName && cpuModel && !modelName.toLowerCase().includes(cpuModel.toLowerCase())
        ? `${modelName} (${cpuModel})`
        : undefined;
    return {
      ...(marketingName ? { marketingName } : {}),
      ...(modelName ? { modelName } : {}),
      ...(model ? { model } : {}),
      ...(hardwareModel && hardwareModel !== model ? { hardwareModel } : {}),
      ...(cpuModel ? { cpuModel } : {}),
    };
  } catch {
    return {};
  }
};

const getWindowsDeviceModelSpecs = async (): Promise<Partial<RegisteredDeviceSpecs>> => {
  try {
    const { stdout: raw } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '$cs=Get-CimInstance Win32_ComputerSystem; $cpu=Get-CimInstance Win32_Processor | Select-Object -First 1; @{Model=$cs.Model; Manufacturer=$cs.Manufacturer; Cpu=$cpu.Name} | ConvertTo-Json -Compress',
      ],
      { encoding: 'utf8', timeout: 3000, killSignal: 'SIGKILL', windowsHide: true }
    );
    const parsed = JSON.parse(raw) as { Model?: string; Manufacturer?: string; Cpu?: string };
    const modelName = sanitizeRegisteredDeviceModelText(parsed.Model);
    const productName = sanitizeRegisteredDeviceModelText(
      [parsed.Manufacturer, parsed.Model].filter(Boolean).join(' ')
    );
    const cpuModel = sanitizeRegisteredDeviceModelText(parsed.Cpu);
    return {
      ...(modelName ? { modelName } : {}),
      ...(productName && productName !== modelName ? { productName } : {}),
      ...(cpuModel ? { cpuModel } : {}),
    };
  } catch {
    return {};
  }
};

const readTrimmedSystemFile = (filePath: string): string | undefined => {
  try {
    const value = fs.readFileSync(filePath, 'utf8').trim();
    return value || undefined;
  } catch {
    return undefined;
  }
};

const getLinuxDeviceModelSpecs = (): Partial<RegisteredDeviceSpecs> => {
  const productName = sanitizeRegisteredDeviceModelText(
    readTrimmedSystemFile('/sys/class/dmi/id/product_name')
  );
  const productVersion = sanitizeRegisteredDeviceModelText(
    readTrimmedSystemFile('/sys/class/dmi/id/product_version')
  );
  const sysVendor = sanitizeRegisteredDeviceModelText(
    readTrimmedSystemFile('/sys/class/dmi/id/sys_vendor')
  );
  return {
    ...(productName ? { modelName: productName } : {}),
    ...(productVersion && productVersion !== productName ? { model: productVersion } : {}),
    ...(sysVendor && productName ? { productName: `${sysVendor} ${productName}` } : {}),
  };
};

const readRegisteredDeviceModelSpecs = async (): Promise<Partial<RegisteredDeviceSpecs>> => {
  switch (process.platform) {
    case 'darwin':
      return getMacDeviceModelSpecs();
    case 'win32':
      return getWindowsDeviceModelSpecs();
    case 'linux':
      return getLinuxDeviceModelSpecs();
    default:
      return {};
  }
};

let deviceModelCache: {
  platform: string;
  at: number;
  value: Partial<RegisteredDeviceSpecs>;
} | null = null;
let deviceModelRefresh: Promise<Partial<RegisteredDeviceSpecs>> | null = null;
const getRegisteredDeviceModelSpecs = (): Promise<Partial<RegisteredDeviceSpecs>> => {
  const cacheTtl =
    deviceModelCache && Object.keys(deviceModelCache.value).length ? 24 * 60 * 60_000 : 60_000;
  if (
    deviceModelCache?.platform === process.platform &&
    Date.now() - deviceModelCache.at < cacheTtl
  ) {
    return Promise.resolve(deviceModelCache.value);
  }
  if (!deviceModelRefresh) {
    const platform = process.platform;
    deviceModelRefresh = readRegisteredDeviceModelSpecs()
      .then(value => {
        deviceModelCache = { platform, at: Date.now(), value };
        return value;
      })
      .finally(() => {
        deviceModelRefresh = null;
      });
  }
  return deviceModelRefresh;
};

const resolveRootStoragePath = (): string => {
  if (process.platform === 'win32') {
    return process.env.SystemDrive ? `${process.env.SystemDrive}\\` : 'C:\\';
  }
  return '/';
};

export async function getDetailedDeviceInfo(deviceNameOverride?: string | null): Promise<{
  deviceId: string;
  deviceName: string;
  platform: RegisteredDevicePlatform;
  specs: RegisteredDeviceSpecs;
}> {
  const baseInfo = getDeviceInfo(deviceNameOverride);
  let storageGb: number | undefined;
  let storageFreeGb: number | undefined;

  try {
    // macOS exposes a read-only system volume at /; data consumes shared APFS
    // space. Probe the user's data volume for the space the runtime can use.
    const stats = await fsPromises.statfs(os.homedir() || resolveRootStoragePath());
    const totalBytes = Number(stats.bsize) * Number(stats.blocks);
    if (Number.isFinite(totalBytes) && totalBytes > 0) {
      storageGb = roundSpecNumber(totalBytes / 1024 ** 3);
    }
    const freeBytes = Number(stats.bsize) * Number(stats.bavail);
    if (Number.isFinite(freeBytes) && freeBytes >= 0) {
      storageFreeGb = roundSpecNumber(freeBytes / 1024 ** 3);
    }
  } catch {
    storageGb = undefined;
  }

  const cpus = os.cpus();
  const cpuModel = cpus[0]?.model?.trim() || undefined;
  const osVersion = os.release().trim() || undefined;
  const [battery, modelSpecs] = await Promise.all([
    getRegisteredDeviceBatterySpecs(),
    getRegisteredDeviceModelSpecs(),
  ]);
  const sanitizedCpuModel =
    modelSpecs.cpuModel ?? sanitizeRegisteredDeviceModelText(cpuModel) ?? undefined;

  return {
    ...baseInfo,
    platform: toRegisteredDevicePlatform(),
    specs: {
      ...modelSpecs,
      architecture: os.arch(),
      ...(osVersion ? { osVersion } : {}),
      ...(sanitizedCpuModel ? { cpuModel: sanitizedCpuModel } : {}),
      ...(cpus.length > 0 ? { cpuCores: cpus.length } : {}),
      memoryGb: roundSpecNumber(os.totalmem() / 1024 ** 3),
      ...(storageGb ? { storageGb } : {}),
      ...(storageFreeGb !== undefined ? { storageFreeGb } : {}),
      ...(battery ? { battery } : {}),
    },
  };
}
