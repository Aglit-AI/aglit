import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseComputerSetupResources } from '../../../../../host-setup-shared/src/contracts/customer-computer-resources';
import { computerIdPattern, computerNamePattern, employeeIdPattern, type Computer, type ComputerCatalog, type ComputerState } from './model';

declare const __AGLIT_DESKTOP_VM_ONLY__: boolean;

export function supportsThisMachine(): boolean {
  if (typeof __AGLIT_DESKTOP_VM_ONLY__ !== 'undefined' && __AGLIT_DESKTOP_VM_ONLY__) return false;
  const runtime = process as NodeJS.Process & { mas?: boolean; windowsStore?: boolean };
  return !runtime.mas && !runtime.windowsStore;
}

function validateCatalog(catalog: ComputerCatalog): void {
  if (!catalog || !Number.isSafeInteger(catalog.revision) || catalog.revision < 0 || !Array.isArray(catalog.computers))
    throw Error('Invalid computers catalog');
  const ids = new Set<string>();
  let hasThisMachine = false;
  for (const computer of catalog.computers) {
    if (!computer || typeof computer.id !== 'string' || !computerIdPattern.test(computer.id) || ids.has(computer.id) ||
        typeof computer.name !== 'string' || !computerNamePattern.test(computer.name) ||
        typeof computer.employeeId !== 'string' || !employeeIdPattern.test(computer.employeeId) ||
        !['darwin', 'win32', 'linux'].includes(computer.platform) || !computer.state)
      throw Error('Invalid computer in catalog');
    const state = computer.state;
    if (state.status === 'failed' ? typeof state.reason !== 'string' || !state.reason.trim() :
        !['not-set-up', 'setting-up', 'stopped', 'starting', 'running', 'stopping'].includes(state.status))
      throw Error('Invalid computer state');
    if (computer.kind === 'vm') {
      if (!['darwin', 'win32'].includes(computer.platform)) throw Error('Invalid VM platform');
      parseComputerSetupResources(computer.resources);
    } else {
      if (computer.kind !== 'this-machine' || hasThisMachine) throw Error('Invalid this-machine catalog entry');
      hasThisMachine = true;
    }
    ids.add(computer.id);
  }
}

export class ComputerStore {
  private readonly directory: string;
  private readonly path: string;

  constructor(profilePath: string) {
    this.directory = join(profilePath, 'computers');
    this.path = join(this.directory, 'catalog.json');
  }

  private read(): ComputerCatalog {
    let contents: string;
    try {
      contents = readFileSync(this.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { revision: 0, computers: [] };
      throw error;
    }
    const catalog = JSON.parse(contents) as ComputerCatalog;
    validateCatalog(catalog);
    return catalog;
  }

  list(): ComputerCatalog {
    const catalog = this.read();
    return supportsThisMachine() ? catalog : { ...catalog, computers: catalog.computers.filter(computer => computer.kind === 'vm') };
  }

  add(computer: Computer): ComputerCatalog {
    if (computer.kind === 'this-machine' && !supportsThisMachine()) throw Error('This machine is not available on this build.');
    const catalog = this.read();
    if (computer.kind === 'this-machine' && catalog.computers.some(entry => entry.kind === 'this-machine'))
      throw Error('This installation already has a This machine computer.');
    return this.write({ revision: catalog.revision + 1, computers: [...catalog.computers, computer] });
  }

  remove(id: string): ComputerCatalog {
    const catalog = this.read();
    const computer = catalog.computers.find(entry => entry.id === id);
    if (!computer || (computer.kind === 'this-machine' && !supportsThisMachine())) throw Error('Computer not found.');
    return this.write({ revision: catalog.revision + 1, computers: catalog.computers.filter(entry => entry.id !== id) });
  }

  recordVmState(id: string, status: Exclude<ComputerState['status'], 'failed'>): ComputerCatalog {
    const catalog = this.read();
    const computer = catalog.computers.find(entry => entry.id === id);
    if (!computer || computer.kind !== 'vm') throw Error('VM computer not found.');
    if (computer.state.status === status) return this.list();
    const updated = { ...computer, state: { status } };
    return this.write({ revision: catalog.revision + 1, computers: catalog.computers.map(entry => entry.id === id ? updated : entry) });
  }

  recordVmDiskSize(id: string, employeeId: string, diskGB: number): void {
    const catalog = this.read();
    const computer = catalog.computers.find(entry => entry.id === id);
    if (computer?.kind !== 'vm' || computer.platform !== 'darwin' || computer.employeeId !== employeeId ||
        computer.state.status !== 'running' || diskGB < computer.resources.diskGB)
      throw Error('The VM changed during disk growth. Check its state with aglit vm status.');
    if (diskGB === computer.resources.diskGB) return;
    const updated = { ...computer, resources: { ...computer.resources, diskGB } };
    this.write({ revision: catalog.revision + 1, computers: catalog.computers.map(entry => entry.id === id ? updated : entry) });
  }

  private write(catalog: ComputerCatalog): ComputerCatalog {
    validateCatalog(catalog);
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const temporary = join(this.directory, `${randomUUID()}.tmp`);
    const file = openSync(temporary, 'wx', 0o600);
    try {
      try {
        writeFileSync(file, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
      renameSync(temporary, this.path);
    } finally {
      rmSync(temporary, { force: true });
    }
    return supportsThisMachine() ? catalog : { ...catalog, computers: catalog.computers.filter(computer => computer.kind === 'vm') };
  }
}
