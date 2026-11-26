import type { ComputerSetupResources } from '../../../../../host-setup-shared/src/contracts/customer-computer-resources';

export type ComputerPlatform = 'darwin' | 'win32' | 'linux';
export type ComputerState =
  | { status: 'not-set-up' | 'setting-up' | 'stopped' | 'starting' | 'running' | 'stopping' }
  | { status: 'failed'; reason: string };

type ComputerIdentity = {
  id: string;
  name: string;
  employeeId: string;
  state: ComputerState;
};

export type VmPlatform = Exclude<ComputerPlatform, 'linux'>;
export type VmComputer = ComputerIdentity & {
  kind: 'vm';
  platform: VmPlatform;
  resources: ComputerSetupResources;
};
export type Computer = VmComputer | (ComputerIdentity & {
  kind: 'this-machine';
  platform: ComputerPlatform;
});
export type ComputerCatalog = { revision: number; computers: Computer[] };

export const computerIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const employeeIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
export const computerNamePattern = /^(?!\s)(?!.*\s$)[^\p{Cc}\p{Cf}\u2028\u2029]{1,120}$/u;
