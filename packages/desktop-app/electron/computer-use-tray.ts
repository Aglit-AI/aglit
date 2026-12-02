import { Menu, type MenuItemConstructorOptions, type Tray } from 'electron';

type TrayEnvironment = 'dev' | 'staging' | null;

export type ComputerUseTrayState = {
  email?: string;
  anywhereAccessEnabled: boolean;
  consoleAvailable: boolean;
  stagedUpdateVersion?: string;
};

type TrayActions = {
  openConsole(): void;
  signIn(): void;
  setAnywhereAccess(enabled: boolean): void;
  restartForUpdate(): void;
  quit(): void;
};

export function setDesktopTrayIdentity(tray: Tray, environment: TrayEnvironment, details = ''): void {
  const label = environment === 'staging' ? 'STAGING' : environment === 'dev' ? 'DEV' : '';
  const scope = environment === 'staging' ? ' (STAGING)' : environment === 'dev' ? ' (Dev)' : '';
  tray.setToolTip('Aglit Computer Use' + scope + details);
  if (process.platform === 'darwin') tray.setTitle(label);
}

export function configureComputerUseTray(
  tray: Tray,
  environment: TrayEnvironment,
  actions: TrayActions,
  state?: ComputerUseTrayState,
  changingAccess = false,
): void {
  setDesktopTrayIdentity(tray, environment);
  const accessEnabled = state?.anywhereAccessEnabled === true;
  const items: MenuItemConstructorOptions[] = [];
  if (process.platform === 'win32' && environment === 'staging') {
    items.push({ label: 'STAGING', enabled: false }, { type: 'separator' });
  }
  items.push(
    { label: 'Console', enabled: state?.consoleAvailable === true && !changingAccess, click: actions.openConsole },
    { label: 'Anywhere Access', type: 'checkbox', checked: accessEnabled,
      enabled: Boolean(state?.email) && !changingAccess, click: () => actions.setAnywhereAccess(!accessEnabled) },
    { type: 'separator' },
    { label: state?.email || (state ? 'Not signed in' : 'Account unavailable'), enabled: false },
  );
  if (!state?.email) items.push({ label: 'Sign In', click: actions.signIn });
  items.push({ type: 'separator' });
  if (state?.stagedUpdateVersion) {
    items.push({ label: `Restart to Update (${state.stagedUpdateVersion})`, enabled: !changingAccess, click: actions.restartForUpdate });
  }
  items.push({ label: 'Quit', click: actions.quit });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}
