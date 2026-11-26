import { randomUUID } from 'node:crypto';
import { statfsSync } from 'node:fs';
import { availableParallelism, freemem } from 'node:os';
import { isAbsolute } from 'node:path';
import { computerSetupDefaultDiskGB, parseComputerSetupResources } from '../../../../../host-setup-shared/src/contracts/customer-computer-resources';
import { computerIdPattern, computerNamePattern, employeeIdPattern } from './model';
import { admitVmStart, occupiesVmCapacity } from './running-policy';
import { ComputerStore, supportsThisMachine } from './store';
import { vmModules } from './vm';

export const computerControlFields = {
  'computers-list': [],
  'computers-add': ['kind', 'name', 'employee_id', 'resources'],
  'computers-start': ['id'],
  'computers-stop': ['id'],
  'computers-remove': ['id'],
} satisfies Record<string, string[]>;

declare const __AGLIT_DESKTOP_VM_ONLY__: boolean;

function parseResources(raw: string) {
  if (typeof raw !== 'string' || raw.length > 512) throw Error('Provide VM CPU and memory resources as JSON.');
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw Error('VM resources must be valid JSON.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Provide a VM resource object.');
  return parseComputerSetupResources({ diskGB: computerSetupDefaultDiskGB, ...value });
}

export function validateComputerControlFields(input: Record<string, string>): void {
  if (input.action === 'computers-list') return;
  if (input.action !== 'computers-add') {
    if (typeof input.id !== 'string' || !computerIdPattern.test(input.id)) throw Error('A valid computer ID is required.');
    return;
  }
  if (input.kind !== 'vm' && input.kind !== 'this-machine') throw Error('Choose vm or this-machine.');
  if (typeof input.name !== 'string' || !computerNamePattern.test(input.name)) throw Error('Enter a computer name of 1–120 characters without surrounding spaces or control characters.');
  if (typeof input.employee_id !== 'string' || !employeeIdPattern.test(input.employee_id)) throw Error('A valid employee ID is required.');
  if (input.kind === 'vm') parseResources(input.resources);
  else if (Object.hasOwn(input, 'resources')) throw Error('This machine does not accept VM resources.');
}

export async function executeComputerCatalogControl(input: Record<string, string>): Promise<unknown> {
  const profile = process.env.AGLIT_USER_DATA_PATH;
  if (!profile || !isAbsolute(profile)) throw Error('The Desktop runtime profile is not initialized.');
  const platform = process.platform;
  const store = new ComputerStore(profile);
  if (input.action === 'computers-list') return store.list();
  if (input.action === 'computers-add') {
    const identity = { id: randomUUID(), name: input.name, employeeId: input.employee_id, state: { status: 'not-set-up' } as const };
    if (input.kind === 'vm') {
      if (platform !== 'darwin' && platform !== 'win32') throw Error('VM computers are not available on this platform.');
      return store.add({ ...identity, platform, kind: 'vm', resources: parseResources(input.resources) });
    }
    if (typeof __AGLIT_DESKTOP_VM_ONLY__ === 'undefined' || !__AGLIT_DESKTOP_VM_ONLY__) {
      if (supportsThisMachine() && (platform === 'darwin' || platform === 'win32' || platform === 'linux'))
        return store.add({ ...identity, platform, kind: 'this-machine' });
    }
    throw Error('This machine is not available on this build.');
  }
  const { computers } = store.list();
  const computer = computers.find(entry => entry.id === input.id);
  if (!computer) throw Error('Computer not found.');
  if (input.action === 'computers-remove' && computer.state.status === 'not-set-up') return store.remove(computer.id);
  if (computer.kind === 'this-machine') return { ok: false, code: 'not-available', reason: 'This machine setup and lifecycle operations are not available on this build.' };
  const vm = vmModules[computer.platform];
  if (input.action === 'computers-start') {
    if (occupiesVmCapacity(computer)) return { ok: false, code: 'invalid-state', reason: `“${computer.name}” is already running or changing state.` };
    let available;
    if (computer.platform === 'win32') {
      try {
        const disk = statfsSync(profile);
        const reservedCpu = computers.filter(entry => entry.platform === 'win32' && occupiesVmCapacity(entry))
          .reduce((total, entry) => total + (entry.kind === 'vm' ? entry.resources.cpuCount : 0), 0);
        available = { cpuCount: Math.max(0, availableParallelism() - reservedCpu), memoryMiB: Math.floor(freemem() / 2 ** 20), diskGB: Math.floor(disk.bavail * disk.bsize / 1e9) };
      } catch {
        return { ok: false, code: 'insufficient-resources', reason: 'Windows host capacity could not be measured.' };
      }
    }
    const admission = admitVmStart(computer, computers, available);
    if (!admission.ok) return admission;
    return vm.start(computer);
  }
  if (input.action === 'computers-stop') return vm.stop(computer);
  if (input.action === 'computers-remove') {
    if (occupiesVmCapacity(computer)) return { ok: false, code: 'invalid-state', reason: `Stop “${computer.name}” before removing it.` };
    const result = await vm.delete(computer);
    return result.ok ? store.remove(input.id) : result;
  }
  throw Error('Unknown computer action.');
}
