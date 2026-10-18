/** Native owner-bound settings. No VM identity, path, hash or command is accepted. */
export const customerVmResourcesSchema = {
  type: 'object', additionalProperties: false, required: ['cpuCount', 'memoryMiB', 'display'],
  properties: {
    cpuCount: { type: 'integer', minimum: 1, maximum: 64 },
    memoryMiB: { type: 'integer', minimum: 2048, maximum: 131072 },
    display: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false,
      required: ['width', 'height'], properties: {
        width: { type: 'integer', minimum: 640, maximum: 7680 },
        height: { type: 'integer', minimum: 480, maximum: 4320 },
      } }] },
  },
} as const;
export type CustomerVmResources = { cpuCount: number; memoryMiB: number; display: { width: number; height: number } | null };
export type CustomerVmResourceLimits = { cpuMin?: number; memoryMinMiB?: number; cpuMax: number; memoryMaxMiB: number };
export type CustomerVmResourceState = { values: CustomerVmResources; limits: CustomerVmResourceLimits;
  stopped: boolean; editable: boolean; revision: number; changeUnavailableReason?: 'native-restart-recovery-unavailable' };
export function customerVmResourceLimits(cpuCount: number, memoryBytes: number): CustomerVmResourceLimits {
  if (!Number.isSafeInteger(cpuCount) || cpuCount < 2 || !Number.isSafeInteger(memoryBytes)) throw Error('Native resource limits unavailable');
  const limits = { cpuMin: 1, memoryMinMiB: 2048, cpuMax: Math.min(64, cpuCount - 1), memoryMaxMiB: Math.min(131072, Math.floor(memoryBytes / 1048576) - 2048) };
  if (limits.memoryMaxMiB < 2048) throw Error('More host memory is required');
  return limits;
}
export function parseCustomerVmResources(value: unknown, limits: CustomerVmResourceLimits): CustomerVmResources {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Closed VM resources required');
  const v = value as Record<string, unknown>;
  if (Object.keys(v).sort().join(',') !== 'cpuCount,display,memoryMiB' ||
      !Number.isSafeInteger(v.cpuCount) || (v.cpuCount as number) < Math.max(1, limits.cpuMin ?? 1) || (v.cpuCount as number) > Math.min(64, limits.cpuMax) ||
      !Number.isSafeInteger(v.memoryMiB) || (v.memoryMiB as number) < Math.max(2048, limits.memoryMinMiB ?? 2048) || (v.memoryMiB as number) > Math.min(131072, limits.memoryMaxMiB))
    throw Error('VM CPU or memory is outside this computer’s limits');
  if (v.display !== null) {
    if (!v.display || typeof v.display !== 'object' || Array.isArray(v.display)) throw Error('Closed VM display required');
    const d = v.display as Record<string, unknown>;
    if (Object.keys(d).sort().join(',') !== 'height,width' || !Number.isSafeInteger(d.width) || !Number.isSafeInteger(d.height) ||
        (d.width as number) < 640 || (d.width as number) > 7680 || (d.height as number) < 480 || (d.height as number) > 4320)
      throw Error('VM display is outside the supported range');
  }
  return { cpuCount: v.cpuCount as number, memoryMiB: v.memoryMiB as number,
    display: v.display === null ? null : { width: (v.display as { width: number }).width, height: (v.display as { height: number }).height } };
}
