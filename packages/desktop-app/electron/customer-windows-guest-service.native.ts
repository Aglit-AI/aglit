import { startCustomerGuestService } from './customer-guest-service';
import type { CustomerGuestServiceCapabilities } from './customer-guest-service-contract';
export function startCustomerWindowsGuestService(signal: AbortSignal, capabilities: CustomerGuestServiceCapabilities) {
  if (process.platform !== 'win32') throw new Error('Native Windows guest service required');
  return startCustomerGuestService(signal, capabilities);
}
