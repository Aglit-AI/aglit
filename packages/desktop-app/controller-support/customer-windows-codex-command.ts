import type { CustomerCodexCommand } from './customer-codex-login';
import {resolveCustomerWindowsCodexCommand} from './customer-windows-codex-login';

/** Host OAuth uses its private reviewed CLI dependency, without registering or
 * launching the physical host's Codex desktop app. */
export async function resolveCustomerWindowsCodexLoginCommand(root: string, assertOwner: () => Promise<unknown>,
  signal: AbortSignal): Promise<CustomerCodexCommand> {
  const command=await resolveCustomerWindowsCodexCommand({profile:root,assertOwner,signal},'dependency');
  return {command,args:[]};
}
