import type { BrowserWindow } from 'electron';
import { createCustomerControllerStorage } from '../../desktop-app/electron/customer-controller-storage';
import { mountCustomerSetup, isCustomerMacSetup } from './customer-setup-main';
import { LocalMacGuestController } from '../../desktop-app/electron/local-mac-guest';
import { startCustomerGuestModelSelection } from './customer-guest-model-selection';
import type { mountCustomerControllerAccounts } from './customer-controller-accounts';
import type { CustomerHostProductConnection } from './customer-host-product-connection';
import type { CustomerHostComputerContext } from './customer-host-computers';
import type { AdmittedMacStoreRuntime } from '../../desktop-app/electron/customer-mac-store-runtime';

type MacSetup = Extract<ReturnType<typeof mountCustomerSetup>, { custody: unknown }>;
export interface CustomerMacComputerContext extends CustomerHostComputerContext {
  setup: MacSetup;
  connection(): CustomerHostProductConnection | undefined;
}

/** One native setup/runtime owner per profile. No global selected-VM pointers. */
export function openCustomerMacComputerContext(deps: {
  profile: string; window(): BrowserWindow; origin: string;
  macStoreRuntime?: Readonly<AdmittedMacStoreRuntime>;
  accounts: ReturnType<typeof mountCustomerControllerAccounts>;
  assertRuntime(): void; active(): boolean;
  show(setup: boolean): Promise<void>;
  changed(): void;
}): CustomerMacComputerContext {
  let product: CustomerHostProductConnection | undefined;
  let setup: MacSetup;
  const controller = new LocalMacGuestController(() => deps.changed(), {
    resolve: options => {
      if (!setup || !('authority' in setup)) throw Error('Native Mac computer required');
      return setup.authority.resolve(options);
    },
  }, () => {
    if (!setup || !('custody' in setup) || !('tartExecutable' in setup.custody)) throw Error('Native Tart enrollment required');
    return setup.custody.tartExecutable();
  });
  const shutdown = async () => {
    if (!('custody' in setup)) throw Error('Native Mac computer required');
    await setup.custody.cancelFactorySetup();
    await controller.stop(undefined, 'user-stop');
    await setup.custody.stopVendorGuestExplicitly();
    product = undefined; deps.changed();
  };
  const created = mountCustomerSetup({ profile: deps.profile, registerIpc: false,
    ...(deps.macStoreRuntime ? { macStoreRuntime: deps.macStoreRuntime } : {}),
    storage: createCustomerControllerStorage(deps.profile, deps.assertRuntime), accounts: deps.accounts,
    window: deps.window, origin: deps.origin, active: deps.active,
    status: () => controller.getStatus(), guestModels: startCustomerGuestModelSelection,
    startGuest: async options => {
      const active = await controller.start(options);
      if ('completeExplicitVendorStart' in setup.custody) await setup.custody.completeExplicitVendorStart(options);
      product = { url: active.url, token: active.token, isLive: () => controller.getStatus().state === 'ready' };
      deps.changed(); await deps.show(false); return { success: true, ...active.status };
    }, stopGuest: shutdown, openProduct: () => deps.show(false),
    focusGuestWindow: async () => { if (!('custody' in setup)) return false; await setup.custody.openSetup(); return true; },
  });
  if (!isCustomerMacSetup(created)) throw Error('Native Mac computer required');
  setup = created;
  return { setup, connection: () => product,
    assertSelectionIdle: () => setup.assertSelectionIdle(),
    delete: setup.deleteComputer,
    describe: () => setup.describeComputer(),
    async show() {
      await deps.show(!product?.isLive?.());
    },
    shutdown,
    async dispose() {
      setup.assertSelectionIdle();
      const current=await setup.custody.current();if(current.vmId&&current.state!=='enrolled')throw Error('Finish the original mini computer setup before closing');
      await setup.custody.suspendVendorGuestExplicitly();
      await controller.stop(undefined,'host-close');
      await setup.custody.suspendVendorGuestExplicitly();
      product=undefined;deps.changed();setup.dispose();
    },
  };
}
