import type { CustomerCliBootstrap } from './customer-cli-bootstrap.cjs';

export const desktopCliTreeName: 'customer-cli-bootstrap';
export function createDesktopMacCliBootstrap(root: string): {
  archive: Buffer;
  descriptor: Omit<CustomerCliBootstrap, 'kind' | 'protocol' | 'cliVersion'>;
};
