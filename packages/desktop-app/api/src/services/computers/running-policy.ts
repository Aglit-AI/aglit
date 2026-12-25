import type { Computer, VmComputer } from './model';

export type AvailableVmResources = { cpuCount: number; memoryMiB: number; diskGB?: number };
export type VmAdmission = { ok: true } | { ok: false; code: 'running-limit' | 'insufficient-resources'; reason: string };

// Match the host's free-space reserve in controller-support/customer-computer-resources.ts.
const windowsResumeHeadroomGB = 20;

export function occupiesVmCapacity(computer: Computer): boolean {
  return computer.kind === 'vm' && ['setting-up', 'starting', 'running', 'stopping'].includes(computer.state.status);
}

export function admitVmStart(
  computer: VmComputer,
  computers: readonly Computer[],
  windowsAvailable?: AvailableVmResources,
  mode: 'standard' | 'resume-enrolled' = 'standard',
): VmAdmission {
  const active = computers.filter(entry => entry.id !== computer.id && entry.platform === computer.platform && occupiesVmCapacity(entry));
  const names = active.map(entry => `“${entry.name}”`).join(', ');
  if (computer.platform === 'darwin') {
    const limit = 2;
    if (active.length >= limit) return {
      ok: false, code: 'running-limit',
      reason: `macOS allows at most ${limit} VM computers to run at once. Running or in transition: ${names}. Stop one before starting “${computer.name}”.`,
    };
    return { ok: true };
  }
  if (!windowsAvailable) return { ok: false, code: 'insufficient-resources', reason: 'Windows host capacity could not be measured.' };
  // A resume may only open the existing installed VHDX. Leave room for
  // writes to its dynamic disk without reserving the whole virtual disk again.
  const requiredDiskGB = mode === 'resume-enrolled' && computer.state.status === 'setting-up'
    ? windowsResumeHeadroomGB : computer.state.status === 'stopped' ? 0 : computer.resources.diskGB;
  if (requiredDiskGB && windowsAvailable.diskGB === undefined) return {
    ok: false, code: 'insufficient-resources', reason: 'Windows host disk capacity could not be measured.',
  };
  const limits = [
    ['CPU', 'cores', computer.resources.cpuCount, windowsAvailable.cpuCount],
    ['memory', 'MiB', computer.resources.memoryMiB, windowsAvailable.memoryMiB],
    ...(requiredDiskGB ? [['disk', 'GB', requiredDiskGB, windowsAvailable.diskGB ?? 0] as const] : []),
  ] as const;
  const shortages = limits.filter(([, , needed, available]) => needed > available)
    .map(([name, unit, needed, available]) => `${name}: needs ${needed} ${unit}, ${available} ${unit} available`);
  return shortages.length ? {
    ok: false, code: 'insufficient-resources',
    reason: `Not enough Windows host resources to start “${computer.name}”: ${shortages.join('; ')}.${names ? ` Running or in transition: ${names}.` : ''}`,
  } : { ok: true };
}
