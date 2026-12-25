import { hostInventory } from './host-inventory';
import { randomUUID } from 'node:crypto';
import { statfsSync } from 'node:fs';
import { availableParallelism, freemem } from 'node:os';
import { isAbsolute } from 'node:path';
import { computerSetupDefaultDiskGB, parseComputerSetupResources } from '../../../../../host-setup-shared/src/contracts/customer-computer-resources';
import { computerIdPattern, computerNamePattern, employeeIdPattern, type VmComputer } from './model';
import { admitVmStart, occupiesVmCapacity } from './running-policy';
import { ComputerStore, supportsThisMachine } from './store';
import { desktopVmModule, unavailableVm, type VmGuestAccountAction, type VmModule, type VmResult } from './vm';

export const computerControlFields = {
  'computers-list': [],
  'computers-add': ['kind', 'name', 'employee_id', 'resources'],
  'computers-start': ['id'],
  'computers-stop': ['id'],
  'computers-remove': ['id'],
} satisfies Record<string, string[]>;

export const vmCliControlFields = {
  'vm-list': [],
  'vm-status': ['id'],
  'vm-init': ['id', 'name', 'create', 'disk_gb'],
  'vm-resize': ['id', 'disk_gb', 'restart'],
  'vm-start': ['id'],
  'vm-stop': ['id'],
  'vm-view': ['id'],
  'vm-ssh': ['id'],
  'vm-guest': ['id', 'guest_action', 'email', 'code'],
} satisfies Record<string, string[]>;

declare const __AGLIT_DESKTOP_VM_ONLY__: boolean;

// Native UI and SDK can load separate bundles in the same Desktop process.
const registry = globalThis as typeof globalThis & { __aglitVmCatalogChanges?: Map<string, Promise<void>> };
const pendingCatalogMutations = registry.__aglitVmCatalogChanges ??= new Map<string, Promise<void>>();
// Only the serialized catalog mutation writes this guard. Status, view and
// SSH bypass that queue, so keep them off the selected guest across both boots.
const resizingVmByProfile = new Map<string, string>();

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

type DesktopVmScope = {
  employeeId: string;
  assertCurrent(): Promise<void>;
};

export async function executeDesktopVmControl(request: unknown, scope: DesktopVmScope): Promise<unknown> {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw Error('Invalid Desktop VM request.');
  const input = request as Record<string, unknown>;
  const action = input.action;
  if (action !== 'computers-list' && action !== 'computers-add' && action !== 'computers-start' && action !== 'computers-stop')
    throw Error('Invalid Desktop VM action.');
  const fields = action === 'computers-add' ? ['name', 'resources'] : action === 'computers-list' ? [] : ['id'];
  if (Object.keys(input).length !== fields.length + 1 || fields.some(key => typeof input[key] !== 'string'))
    throw Error('Invalid Desktop VM fields.');
  const control: Record<string, string> = { action };
  for (const field of fields) control[field] = input[field] as string;
  if (action === 'computers-add') Object.assign(control, { kind: 'vm', employee_id: scope.employeeId });
  validateComputerControlFields(control);
  return executeComputerCatalogControl(control, scope);
}

export async function executeVmCliControl(input: Record<string, string>, scope: DesktopVmScope): Promise<unknown> {
  const profile = process.env.AGLIT_USER_DATA_PATH;
  const platform = process.platform;
  if (!profile || !isAbsolute(profile) || (platform !== 'darwin' && platform !== 'win32'))
    throw Error('The local Desktop VM runtime is unavailable.');
  const store = new ComputerStore(profile);
  const list = () => store.list().computers.filter((entry): entry is VmComputer =>
    entry.kind === 'vm' && entry.platform === platform && entry.employeeId === scope.employeeId);
  if (input.action === 'vm-list') {
    await scope.assertCurrent();
    // Quitting Desktop (for example for an update) saves running VMs without a
    // vm-stop, so confirm each VM recorded running with its engine before listing.
    const engine = desktopVmModule(profile, platform);
    if (engine && !pendingCatalogMutations.has(profile)) for (const computer of list()) {
      const recorded = computer.state.status;
      if (recorded !== 'running' && recorded !== 'starting') continue;
      const observed = await engine.inspect(computer).catch(() => null);
      if (!observed?.ok) continue;
      const next = recorded === 'starting' && observed.value === 'running' ? 'running'
        : recorded === 'running' && (observed.value === 'stopped' || observed.value === 'setup-stopped') ? 'stopped' : null;
      if (!next) continue;
      await scope.assertCurrent();
      // A concurrent start or stop owns its transition. Only reconcile an unchanged, idle catalog.
      if (!pendingCatalogMutations.has(profile) && list().some(entry => entry.id === computer.id && entry.state.status === recorded))
        store.recordVmState(computer.id, next);
    }
    const { guests, ...host } = await hostInventory();
    await scope.assertCurrent();
    const desktop = list().map(vm => ({ ...vm, ...host, environment: host.hostEnvironment, managedBy: 'Desktop',
      setupStage: engine?.setupStage?.(vm) }));
    return { computers: [...desktop, ...guests.filter(vm => !desktop.some(other => other.id === vm.id))] };
  }
  if (input.id !== undefined && !computerIdPattern.test(input.id)) throw Error('Provide an exact VM ID.');
  if (input.name !== undefined && (input.id || !computerNamePattern.test(input.name))) throw Error('Provide a name when creating a VM.');
  if (input.create !== undefined && (input.create !== 'true' || !input.name || input.id))
    throw Error('Creating another VM requires a name.');

  const diskGB = input.disk_gb === undefined ? undefined : Number(input.disk_gb);
  if (diskGB !== undefined) {
    if (platform !== 'darwin') throw Error('Custom VM disk sizes are currently available on macOS.');
    if ((input.id && input.action !== 'vm-resize') || !/^[1-9][0-9]{1,3}$/.test(input.disk_gb) || diskGB < 64 || diskGB > 1024)
      throw Error('Choose a macOS VM disk size from 64 to 1024 GB.');
  }

  const select = () => {
    const entries = list();
    const candidates = input.id ? entries.filter(entry => entry.id === input.id)
      : input.create ? entries.filter(entry => entry.name === input.name) : entries;
    if (candidates.length > 1) throw Error('Several VMs match. Run aglit vm list and specify the VM ID.');
    if (candidates[0] && resizingVmByProfile.get(profile) === candidates[0].id)
      throw Error('Wait for disk resizing to finish before using this VM.');
    return candidates[0];
  };
  const vm = desktopVmModule(profile, platform);
  if (!vm) return unavailableVm(platform);
  if (input.action === 'vm-status') {
    await scope.assertCurrent();
    const computer = select();
    if (!computer) throw Error('VM not found in this Desktop profile. Run aglit vm list.');
    // A status check must not wait for the work it is trying to describe.
    const setupStage = vm.setupStage?.(computer);
    if (setupStage) return { id: computer.id, name: computer.name, catalogState: computer.state.status,
      state: 'unresolved', guest: null, setupStage };
    const observation = await vm.inspect(computer);
    await scope.assertCurrent();
    const state = observation.ok ? observation.value : 'unresolved';
    let guest: { connected?: boolean; enabled?: boolean; deviceId?: string; reason?: string } | null = null;
    if (state === 'running' && vm.guestAccount) {
      const result = await vm.guestAccount(computer, 'status', {});
      await scope.assertCurrent();
      guest = result.ok ? {
        connected: typeof result.value.connected === 'boolean' ? result.value.connected : undefined,
        enabled: typeof result.value.enabled === 'boolean' ? result.value.enabled : undefined,
        deviceId: typeof result.value.deviceId === 'string' ? result.value.deviceId : undefined,
      } : { reason: result.reason };
    } else if (state === 'running') {
      guest = { reason: 'This host cannot query guest access. Check the guest with vm ssh or vm view.' };
    }
    const disk = state === 'running' || state === 'stopped' ? await vm.diskState?.(computer) : undefined;
    await scope.assertCurrent();
    return { id: computer.id, name: computer.name, catalogState: computer.state.status, state, guest, disk,
      setupStage: vm.setupStage?.(computer),
      ...(!observation.ok ? { reason: observation.reason } : {}) };
  }
  if (input.action === 'vm-view' || input.action === 'vm-ssh' || input.action === 'vm-guest') {
    // A console or SSH session may be needed while setup waits on a guest
    // prompt. Both paths recheck live native custody before connecting.
    await scope.assertCurrent();
    const computer = select();
    if (!computer) throw Error('VM not found in this Desktop profile. Run aglit vm list.');
    if (input.action === 'vm-view' && vm.view) {
      const viewed = await vm.view(computer);
      return viewed.ok ? { id: computer.id, name: computer.name, viewed: true } : viewed;
    }
    if (input.action === 'vm-ssh' && vm.ssh) return vm.ssh(computer);
    if (input.action === 'vm-guest') {
      const action = input.guest_action as VmGuestAccountAction;
      if (!['status', 'login', 'enable-access', 'browser-status'].includes(action) ||
          (action === 'login' ? typeof input.email !== 'string' || input.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email) ||
            input.code !== undefined && !/^\d{6}$/.test(input.code) : input.email !== undefined || input.code !== undefined))
        throw Error('Invalid VM guest account request.');
      if (computer.state.status !== 'running') throw Error('Start the VM before setting up its account.');
      if (!vm.guestAccount) return { ok: false, code: 'not-available', reason: 'Host-driven guest account setup is not available for this VM platform yet.' };
      const fields: Record<string, string> = action === 'login'
        ? { provider_id: 'email', email: input.email, ...(input.code ? { code: input.code } : {}) } : {};
      const result = await vm.guestAccount(computer, action, fields);
      return result.ok ? { id: computer.id, name: computer.name, guest: result.value } : { ...result, id: computer.id };
    }
    return { ok: false, code: 'not-available', reason: 'This VM action is unavailable on the installed Desktop build.' };
  }

  return serializeCatalogMutation(profile, async () => {
    await scope.assertCurrent();
    if (input.action === 'vm-resize') {
      if (!input.id || diskGB === undefined || input.restart !== 'true')
        throw Error('Provide the VM ID, target disk size and permission to restart the guest.');
      const computer = select();
      if (!computer) throw Error('VM not found in this Desktop profile. Run aglit vm list.');
      if (!vm.resizeDisk) throw Error('Update the owning Mac Desktop to resize this VM.');
      if (computer.state.status !== 'running') throw Error('Start the original Mac VM before resizing its disk.');
      if (diskGB < computer.resources.diskGB) throw Error('Shrinking a VM disk is unsupported.');
      const { id, name } = computer;
      resizingVmByProfile.set(profile, id);
      try {
        const result = await vm.resizeDisk(computer, diskGB, () => scope.assertCurrent());
        await scope.assertCurrent();
        if (!result.ok) return { ...result, id };
        store.recordVmDiskSize(id, scope.employeeId, diskGB);
        return { id, name, state: 'running', catalogState: 'running', disk: { diskGB } };
      } finally {
        resizingVmByProfile.delete(profile);
      }
    }
    const initializing = input.action === 'vm-init';
    // Creation and default selection use the same lock as Desktop UI actions.
    // An explicit new name is also a retry key within this employee's catalog.
    let computer = select();
    if (!computer) {
      if (!initializing || input.id) throw Error('VM not found in this Desktop profile. Run aglit vm list.');
      const created = await mutateComputerCatalog({
        action: 'computers-add', kind: 'vm', employee_id: scope.employeeId,
        name: input.name ?? 'Mini computer', resources: JSON.stringify({ cpuCount: 2, memoryMiB: 4096, diskGB }),
      }, profile, store, scope) as { id?: string; ok?: boolean; reason?: string };
      if (!created.id) return created;
      const added = list().find(entry => entry.id === created.id);
      if (!added) throw Error('The newly recorded VM is unavailable in this Desktop profile.');
      computer = added;
    } else if (input.name && !input.create && input.name !== computer.name) {
      throw Error('The existing VM has a different name. Use its VM ID or pass --new with a name.');
    } else if (diskGB !== undefined && diskGB !== computer.resources.diskGB) {
      throw Error('The existing VM has a different disk size. Use its VM ID to resume setup or choose a new VM name.');
    }

    const { id, name } = computer;
    if (input.action === 'vm-stop') {
      const stopped = await mutateComputerCatalog({ action: 'computers-stop', id }, profile, store, scope) as VmResult;
      return stopped.ok ? { id, name, status: 'stopped' } : stopped;
    }
    if (initializing || input.action === 'vm-start') {
      const observed = await vm.inspect(computer);
      if (!observed.ok) return { ...observed, id };
      if (platform === 'win32' && observed.value === 'setup-running') {
        await scope.assertCurrent();
        if (initializing) throw Error('Stop the Windows VM before resuming guest setup.');
        return { id, name, status: 'setup-running' };
      }
      if (initializing && observed.value === 'setup-running' && computer.state.status === 'setting-up') {
        await scope.assertCurrent();
        const resumed = await vm.provision(computer);
        if (!resumed.ok) return { ...resumed, id };
        store.recordVmState(id, 'running');
      } else if (observed.value !== 'running') {
        // Only an explicit Windows CLI start may boot an enrolled guest independently of app setup.
        const action = !initializing && platform === 'win32' ? 'vm-start' : 'computers-start';
        const started = await mutateComputerCatalog({ action, id }, profile, store, scope) as VmResult;
        if (!started.ok) return { ...started, id };
        if (action === 'vm-start' && observed.value === 'setup-stopped')
          return { id, name, status: 'setup-running' };
      } else {
        store.recordVmState(id, 'running');
      }
      if (initializing && vm.initializeGuest) {
        await scope.assertCurrent();
        const initialized = await vm.initializeGuest(computer);
        if (!initialized.ok) return { ...initialized, id };
      }
      return { id, name, status: 'running' };
    }
    throw Error('Unknown VM lifecycle action.');
  });
}

export async function executeComputerCatalogControl(input: Record<string, string>, scope?: DesktopVmScope): Promise<unknown> {
  const profile = process.env.AGLIT_USER_DATA_PATH;
  if (!profile || !isAbsolute(profile)) throw Error('The Desktop runtime profile is not initialized.');
  const store = new ComputerStore(profile);
  const scopedCatalog = (catalog: ReturnType<ComputerStore['list']>) => scope ? {
    ...catalog,
    computers: catalog.computers.filter(entry => entry.kind === 'vm' && entry.platform === process.platform && entry.employeeId === scope.employeeId),
  } : catalog;
  if (input.action === 'computers-list') {
    await scope?.assertCurrent();
    return scopedCatalog(store.list());
  }
  return serializeCatalogMutation(profile, async () => {
    await scope?.assertCurrent();
    if (scope && input.action !== 'computers-add' && !scopedCatalog(store.list()).computers.some(entry => entry.id === input.id))
      throw Error('Computer not found.');
    const result = await mutateComputerCatalog(input, profile, store, scope);
    if (scope && result && typeof result === 'object' && 'computers' in result)
      return scopedCatalog(result as ReturnType<ComputerStore['list']>);
    return result;
  });
}

/**
 * Restart VMs whose engine died with a previous Desktop while they were running:
 * the Desktop was killed (for example `taskkill /T` on the app), crashed, or the
 * computer restarted. A VM's engine is a child of its Desktop, so a demo
 * computer hosted here (Eglit's Production VM on 2026-12-07) otherwise stays off
 * until someone starts it by hand. A VM that its guest or a person shut down is
 * left stopped: its engine exited while the Desktop watched and removed the record.
 */
export async function resumeVmsInterruptedByHost(scope: DesktopVmScope): Promise<Array<{ computer: VmComputer; result: VmResult }>> {
  const profile = process.env.AGLIT_USER_DATA_PATH;
  const platform = process.platform;
  // Windows: the engine's leftover running record. macOS: the RAM image the
  // engine saves when Desktop quits (an update, a restart); see interruptedByHost.
  if (!profile || !isAbsolute(profile) || (platform !== 'win32' && platform !== 'darwin')) return [];
  const vm = desktopVmModule(profile, platform);
  if (!vm?.interruptedByHost) return [];
  const resumed: Array<{ computer: VmComputer; result: VmResult }> = [];
  // The engine's leftover running record is the evidence, not the catalog: a
  // vm-list after startup may already have recorded the dead engine as stopped.
  // 'starting' counts too: a Windows guest whose host enrollment check never
  // finished stays 'starting', and an update then left it stopped (Eglit, 2026-12-08).
  const store = new ComputerStore(profile);
  const interrupted = vm.interruptedByHost.bind(vm);
  for (const candidate of store.list().computers) {
    if (candidate.kind !== 'vm' || candidate.platform !== platform || candidate.employeeId !== scope.employeeId) continue;
    try {
      await serializeCatalogMutation(profile, async () => {
        await scope.assertCurrent();
        const computer = store.list().computers.find(entry => entry.id === candidate.id);
        if (computer?.kind !== 'vm' || computer.platform !== platform || computer.employeeId !== scope.employeeId ||
            !['running', 'starting', 'stopped'].includes(computer.state.status) || !await interrupted(computer)) return;
        const result = await mutateComputerCatalog({ action: 'computers-start', id: computer.id }, profile, store, scope) as VmResult;
        resumed.push({ computer, result });
      }, true);
    } catch (error) {
      resumed.push({ computer: candidate, result: { ok: false, code: 'engine-failed',
        reason: error instanceof Error ? error.message : 'The VM could not be started.' } });
    }
  }
  return resumed;
}

async function serializeCatalogMutation<T>(profile: string, operation: () => Promise<T>, backgroundRecovery = false): Promise<T> {
  if (!backgroundRecovery && pendingCatalogMutations.has(profile))
    throw Error('Desktop is already changing a VM. This command was not queued. Check vm list or vm status VM_ID.');
  const previous = pendingCatalogMutations.get(profile) ?? Promise.resolve();
  const mutation = previous.then(operation);
  const settled = mutation.then(() => {}, () => {});
  pendingCatalogMutations.set(profile, settled);
  try {
    return await mutation;
  } finally {
    if (pendingCatalogMutations.get(profile) === settled) pendingCatalogMutations.delete(profile);
  }
}

async function reconcileVm(store: ComputerStore, vm: VmModule, computer: VmComputer): Promise<VmResult> {
  const observed = await vm.inspect(computer);
  if (!observed.ok) return observed;
  if (observed.value === 'running' || observed.value === 'stopped') {
    store.recordVmState(computer.id, observed.value);
    return { ok: true, value: undefined };
  }
  if (observed.value === 'setup-stopped' && computer.state.status === 'setting-up') {
    return { ok: true, value: undefined };
  }
  if (observed.value === 'unallocated' && ['not-set-up', 'setting-up'].includes(computer.state.status)) {
    store.recordVmState(computer.id, 'not-set-up');
    return { ok: true, value: undefined };
  }
  return { ok: false, code: 'invalid-state', reason: `Native state for “${computer.name}” could not be reconciled. Its catalog state was preserved.` };
}

async function mutateComputerCatalog(input: Record<string, string>, profile: string, store: ComputerStore, scope?: DesktopVmScope): Promise<unknown> {
  const platform = process.platform;
  if (input.action === 'computers-add') {
    const identity = { id: randomUUID(), name: input.name, employeeId: input.employee_id, state: { status: 'not-set-up' } as const };
    if (input.kind === 'vm') {
      if (platform !== 'darwin' && platform !== 'win32') throw Error('VM computers are not available on this platform.');
      if (platform === 'darwin') {
        const available = await desktopVmModule(profile, platform)?.checkAvailability?.() ?? unavailableVm(platform);
        if (!available.ok) return available;
      }
      await scope?.assertCurrent();
      const catalog = store.add({ ...identity, platform, kind: 'vm', resources: parseResources(input.resources) });
      return scope ? { id: identity.id } : catalog;
    }
    if (typeof __AGLIT_DESKTOP_VM_ONLY__ === 'undefined' || !__AGLIT_DESKTOP_VM_ONLY__) {
      if (supportsThisMachine() && (platform === 'darwin' || platform === 'win32' || platform === 'linux'))
        return store.add({ ...identity, platform, kind: 'this-machine' });
    }
    throw Error('This machine is not available on this build.');
  }
  let { computers } = store.list();
  let computer = computers.find(entry => entry.id === input.id);
  if (!computer) throw Error('Computer not found.');
  const removeUnconfigured = input.action === 'computers-remove' && computer.state.status === 'not-set-up';
  if (computer.kind === 'this-machine') return removeUnconfigured ? store.remove(computer.id) : { ok: false, code: 'not-available', reason: 'This machine setup and lifecycle operations are not available on this build.' };
  const vm = desktopVmModule(profile,computer.platform);
  if (!vm || computer.platform !== platform) return removeUnconfigured ? store.remove(computer.id) : unavailableVm(computer.platform);
  const reconciled = await reconcileVm(store, vm, computer);
  if (!reconciled.ok && (input.action !== 'computers-stop' || !occupiesVmCapacity(computer))) return reconciled;
  const startOnly = input.action === 'vm-start' && platform === 'win32';
  if (input.action === 'computers-start' || startOnly) {
    for (const entry of computers) {
      if (entry.kind !== 'vm' || entry.platform !== platform || entry.id === input.id) continue;
      const peer = await reconcileVm(store, vm, entry);
      if (!peer.ok && !occupiesVmCapacity(entry)) return peer;
    }
  }
  ({ computers } = store.list());
  computer = computers.find((entry): entry is VmComputer => entry.kind === 'vm' && entry.id === input.id);
  if (!computer) throw Error('VM computer not found.');
  if (input.action === 'computers-start' || startOnly) {
    // A preserved setup may retry only after the engine verifies its original VM is stopped.
    const resumeSetup = computer.state.status === 'setting-up';
    if (startOnly && computer.state.status === 'not-set-up')
      return { ok: false, code: 'invalid-state', reason: 'Initialize this Windows VM before starting it.' };
    if (!resumeSetup && occupiesVmCapacity(computer)) return { ok: false, code: 'invalid-state', reason: `“${computer.name}” is already running or changing state.` };
    const needsSetup = resumeSetup || computer.state.status === 'not-set-up';
    if (!needsSetup && computer.state.status !== 'stopped') return { ok: false, code: 'invalid-state', reason: `Recover “${computer.name}” before starting it.` };
    // Reconciliation confirmed setup-stopped. Count this VM's CPU once and
    // keep the durable setup reservation until init succeeds.
    const resumeEnrolled = startOnly && resumeSetup;
    const resumingId = resumeEnrolled ? computer.id : undefined;
    let available;
    if (computer.platform === 'win32') {
      try {
        const disk = computer.state.status === 'stopped' ? undefined : statfsSync(profile);
        const reservedCpu = computers.filter(entry => entry.id !== resumingId && entry.platform === 'win32' && occupiesVmCapacity(entry))
          .reduce((total, entry) => total + (entry.kind === 'vm' ? entry.resources.cpuCount : 0), 0);
        available = { cpuCount: Math.max(0, availableParallelism() - reservedCpu), memoryMiB: Math.floor(freemem() / 2 ** 20), ...(disk ? { diskGB: Math.floor(disk.bavail * disk.bsize / 1e9) } : {}) };
      } catch {
        return { ok: false, code: 'insufficient-resources', reason: 'Windows host capacity could not be measured.' };
      }
    }
    const admission = admitVmStart(computer, computers, available, resumeEnrolled ? 'resume-enrolled' : 'standard');
    if (!admission.ok) return admission;
    await scope?.assertCurrent();
    if (resumeEnrolled) return vm.start(computer);
    store.recordVmState(computer.id, needsSetup ? 'setting-up' : 'starting');
    const result = await (needsSetup ? vm.provision(computer) : vm.start(computer));
    if (!result.ok) {
      // A cancelled preflight on a never-allocated VM must not reserve host capacity.
      // Preserve partially installed disks and any uncertain native state.
      if (result.resumeSetup && needsSetup && !resumeSetup) {
        const observed = await vm.inspect(computer).catch(() => null);
        if (observed?.ok && observed.value === 'unallocated') store.recordVmState(computer.id, 'not-set-up');
      }
      return result;
    }
    store.recordVmState(computer.id, 'running');
    return result;
  }
  if (input.action === 'computers-stop') {
    await scope?.assertCurrent();
    if (!occupiesVmCapacity(computer)) return { ok: false, code: 'invalid-state', reason: `“${computer.name}” is not running or changing state.` };
    const interruptedSetup = computer.state.status === 'setting-up';
    if (!interruptedSetup) store.recordVmState(computer.id, 'stopping');
    const result = await vm.stop(computer);
    if (result.ok && !interruptedSetup) store.recordVmState(computer.id, 'stopped');
    return result;
  }
  if (input.action === 'computers-remove') {
    if (occupiesVmCapacity(computer)) return { ok: false, code: 'invalid-state', reason: `Stop “${computer.name}” before removing it.` };
    if (computer.state.status === 'not-set-up') return store.remove(computer.id);
    const result = await vm.delete(computer);
    return result.ok ? store.remove(input.id) : result;
  }
  throw Error('Unknown computer action.');
}
