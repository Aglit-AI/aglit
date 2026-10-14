import { startCustomerGuestService } from './customer-guest-service';
import type { CustomerGuestServiceCapabilities } from './customer-guest-service-contract';
/** Installed controller selects this native-only factory after SDK singleton ownership. */
export function startCustomerMacGuestService(signal: AbortSignal, capabilities: CustomerGuestServiceCapabilities) {
  if (process.platform !== 'darwin') throw new Error('Native Mac guest service required');
  return startCustomerGuestService(signal, capabilities);
}
