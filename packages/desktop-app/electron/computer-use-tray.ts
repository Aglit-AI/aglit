import { Menu, nativeImage, type MenuItemConstructorOptions, type Tray } from 'electron';

type TrayEnvironment = 'dev' | 'staging' | null;

export type ComputerUseTrayState = {
  email?: string;
  anywhereAccessEnabled: boolean | undefined;
  projectSyncEnabled: boolean;
  consoleAvailable: boolean;
  setupIncomplete: boolean;
  browserDisconnected: boolean;
  desktopPermissionsMissing: boolean;
  stagedUpdateVersion?: string;
};

type TrayActions = {
  openConsole(): void;
  signIn(): void;
  finishSetup(): void;
  repairControls(): void;
  setLocalPreference(setting: 'remote-control' | 'project-sync', enabled: boolean): void;
  restartForUpdate(): void;
  quit(): void;
};

function accessIndicator(enabled: boolean) {
  const width = 48;
  const height = 28;
  const pixels = Buffer.alloc(width * height * 4);
  const track = enabled ? [72, 131, 22] : [126, 117, 112];
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const centerY = row + 0.5 - height / 2;
      const centerX = column + 0.5;
      const edge = Math.hypot(centerX - Math.max(14, Math.min(34, centerX)), centerY);
      const alpha = Math.max(0, Math.min(1, 14.5 - edge));
      const knob = Math.max(0, Math.min(1, 9.5 - Math.hypot(centerX - (enabled ? 34 : 14), centerY)));
      const offset = (row * width + column) * 4;
      track.forEach((channel, index) => { pixels[offset + index] = Math.round(alpha * (channel + (255 - channel) * knob)); });
      pixels[offset + 3] = Math.round(alpha * 255);
    }
  }
  return nativeImage.createFromBitmap(pixels, { width, height, scaleFactor: 2 });
}

export function setDesktopTrayIdentity(tray: Tray, environment: TrayEnvironment, details = ''): void {
  const label = environment === 'staging' ? 'STAGING' : environment === 'dev' ? 'DEV' : '';
  const scope = environment === 'staging' ? ' (STAGING)' : environment === 'dev' ? ' (Dev)' : '';
  tray.setToolTip('Aglit Computer Use' + scope + details);
  if (process.platform === 'darwin') tray.setTitle(label);
}

// Use a distinct silhouette even when Windows or macOS renders the tray at 16px.
export function browserWarningIcon() {
  const size = 32;
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 2; y < 30; y++) {
    for (let x = 0; x < size; x++) {
      const distance = Math.abs(x - 15.5);
      if (distance > y / 2) continue;
      const mark = distance < 2 && ((y >= 11 && y <= 20) || (y >= 23 && y <= 26));
      pixels.writeUInt32LE(mark ? 0xff181818 : 0xffffbd24, (y * size + x) * 4);
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size, scaleFactor: process.platform === 'darwin' ? 2 : 1 });
}

export function configureComputerUseTray(
  tray: Tray,
  environment: TrayEnvironment,
  actions: TrayActions,
  state?: ComputerUseTrayState,
  changingAccess = false,
): void {
  const warning = !state ? 'Chrome extension status unavailable'
    : state.browserDisconnected ? 'Chrome extension disconnected' : '';
  setDesktopTrayIdentity(tray, environment, warning ? ' — ' + warning : '');
  // Signed-out setup defaults to requesting approval. Only the preference is checked.
  const accessPreferred = state?.anywhereAccessEnabled ?? Boolean(state && !state.email);
  const accessIcon = accessIndicator(accessPreferred);
  const items: MenuItemConstructorOptions[] = [];
  if (process.platform === 'win32' && environment === 'staging') {
    items.push({ label: 'STAGING', enabled: false }, { type: 'separator' });
  }
  if (warning) items.push({ label: warning, enabled: false });
  items.push(
    { label: 'Console', enabled: state?.consoleAvailable === true && !changingAccess, click: actions.openConsole },
    { label: 'Enable Remote Control', type: 'checkbox', checked: accessPreferred, icon: accessIcon,
      enabled: (Boolean(state?.email) || accessPreferred) && !changingAccess,
      click: () => actions.setLocalPreference('remote-control', !accessPreferred) },
    { label: 'Enable Project Sync', type: 'checkbox', checked: state?.projectSyncEnabled === true,
      icon: accessIndicator(state?.projectSyncEnabled === true),
      enabled: (Boolean(state?.email) || state?.projectSyncEnabled === true) && !changingAccess,
      click: () => actions.setLocalPreference('project-sync', !state?.projectSyncEnabled) },
    { type: 'separator' },
    { label: state?.email || (state ? 'Not signed in' : 'Account unavailable'), enabled: false },
  );
  if (!state?.email) items.push({ label: 'Sign In', click: actions.signIn });
  if (state?.setupIncomplete) {
    if (state.browserDisconnected) items.push({ label: 'Repair Chrome extension connection…', click: actions.repairControls });
    if (state.desktopPermissionsMissing) items.push({ label: 'Repair desktop control permissions…', click: actions.repairControls });
    items.push({ label: 'Setup not complete. Finish setup.', click: actions.finishSetup });
  }
  items.push({ type: 'separator' });
  if (state?.stagedUpdateVersion) {
    items.push({ label: `Restart to Update (${state.stagedUpdateVersion})`, enabled: !changingAccess, click: actions.restartForUpdate });
  }
  items.push({ label: 'Quit', click: actions.quit });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}
