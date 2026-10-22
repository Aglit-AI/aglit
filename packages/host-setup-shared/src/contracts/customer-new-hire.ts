import type { CustomerHostComputersBridge } from './customer-host-computers';

/** Desktop intent never falls back to requesting a cloud computer. */
export async function requestCustomerNewHire(input: {
  desktop: boolean; host?: Pick<CustomerHostComputersBridge, 'create'>;
  email: string; requestCloud(email: string): Promise<void>;
}): Promise<'local' | 'cloud'> {
  if (input.desktop) {
    if (!input.host) throw Error('Open Aglit Host to set up a new mini computer.');
    await input.host.create(); return 'local';
  }
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Error('Enter your email address.');
  await input.requestCloud(email); return 'cloud';
}
