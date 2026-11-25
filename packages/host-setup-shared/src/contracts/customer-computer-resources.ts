/** Creation-only allocation. Existing computers keep their original resources. */
export type ComputerSetupResources = { cpuCount: number; memoryMiB: number; diskGB: number };
/** Disk a new mini computer gets unless the user chooses otherwise. The base images leave too little room for Chrome, the AI app and the runtime. */
export const computerSetupDefaultDiskGB = 100;
export type ComputerSetupResourceOffer = {
  defaults: ComputerSetupResources;
  minimum: ComputerSetupResources;
  maximum: ComputerSetupResources;
};
export function parseComputerSetupResources(value: unknown, offer?: ComputerSetupResourceOffer): ComputerSetupResources {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'cpuCount,diskGB,memoryMiB')
    throw Error('Choose CPU, memory and disk resources');
  const input = value as ComputerSetupResources;
  const minimum = offer?.minimum ?? { cpuCount: 2, memoryMiB: 4096, diskGB: 64 };
  const maximum = offer?.maximum ?? { cpuCount: 64, memoryMiB: 131072, diskGB: 65536 };
  for (const key of ['cpuCount', 'memoryMiB', 'diskGB'] as const) {
    if (!Number.isSafeInteger(input[key]) || input[key] < minimum[key] || input[key] > maximum[key])
      throw Error('Choose resources within this computer’s available limits');
  }
  return { cpuCount: input.cpuCount, memoryMiB: input.memoryMiB, diskGB: input.diskGB };
}
