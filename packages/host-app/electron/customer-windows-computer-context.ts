import type { BrowserWindow } from 'electron';
import type { CustomerHostComputerContext } from './customer-host-computers';
import type { CustomerHostProductConnection } from './customer-host-product-connection';
import { mountCustomerWindowsFirstPartySetup } from '../../desktop-app/electron/customer-windows-setup-main';

export interface CustomerWindowsComputerContext extends CustomerHostComputerContext {
  setup: ReturnType<typeof mountCustomerWindowsFirstPartySetup>;
  connection(): CustomerHostProductConnection | undefined;
}

/** A separate native Windows owner/profile; selection never stops another VM. */
export function openCustomerWindowsComputerContext(deps: {
  profile: string; window(): BrowserWindow; origin: string; active(): boolean;
  show(setup: boolean): Promise<void>; changed(): void;
}): CustomerWindowsComputerContext {
  let product: CustomerHostProductConnection | undefined;
  const disconnect = async () => {
    const old = product; product = undefined; await old?.detach?.(); deps.changed();
  };
  const setup = mountCustomerWindowsFirstPartySetup({ profile: deps.profile, registerIpc: false,
    window: deps.window, origin: deps.origin, active: deps.active,
    onGuestReady: async connection => { try { await disconnect(); product = connection; deps.changed(); await deps.show(false); } catch (error) { if (product === connection) product = undefined; await connection.detach?.(); throw error; } },
    onGuestDisconnected: disconnect,
  });
  return { setup, connection: () => product,
    assertSelectionIdle: () => setup.assertSelectionIdle(),
    describe: () => setup.describeComputer(),
    async show() {
      if (!product?.isLive?.()) {
        await disconnect();
        // Reconnect an already running configured guest only. A stopped/new VM
        // retains the ordinary setup/control path and its original enrollment.
        const description = await setup.describeComputer();
        if (description.controls.state === 'running') product = await setup.openReadyProductUi() ?? undefined;
      }
      deps.changed(); await deps.show(!product?.isLive?.());
    },
    shutdown: () => setup.shutdownComputer(),
    async dispose() { setup.assertSelectionIdle(); await disconnect(); setup.dispose(); },
  };
}
