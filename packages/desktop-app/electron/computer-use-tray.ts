import { app, Menu, nativeImage, type Tray } from 'electron';

type TrayEnvironment = 'dev' | 'staging' | null;

export type ComputerUseTrayState = {
  email?: string;
  teamName?: string;
  anywhereAccessEnabled: boolean;
  webAvailable: boolean;
  /** Runtime version the updater staged for the next launch, if any. */
  stagedUpdateVersion?: string;
};

type TrayActions = {
  openDesktop(): Promise<unknown>;
  openWeb(): Promise<unknown>;
  setAnywhereAccess(enabled: boolean): Promise<unknown>;
  restartForUpdate(): Promise<unknown>;
  onError(message: string): void;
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

export function configureComputerUseTray(tray: Tray, actions: TrayActions, environment: TrayEnvironment, state?: ComputerUseTrayState, busy = false): void {
  setDesktopTrayIdentity(tray, environment);
  const accessEnabled = state?.anywhereAccessEnabled === true;
  const run = (action: () => Promise<unknown>, message: string) => {
    void action().catch(() => actions.onError(message));
  };
  tray.setContextMenu(Menu.buildFromTemplate([
    ...(process.platform === 'win32' && environment === 'staging'
      ? [{ label: 'STAGING', enabled: false }, { type: 'separator' as const }]
      : []),
    { label: 'Desktop Console', click: () => run(actions.openDesktop, 'Could not open Desktop Console.') },
    { label: 'Web Console', enabled: state?.webAvailable === true && !busy,
      click: () => run(actions.openWeb, 'Could not open Web Console. Check your sign-in and Anywhere Access settings.') },
    { type: 'separator' },
    { label: 'Anywhere Access', type: 'checkbox', checked: accessEnabled, icon: accessIndicator(accessEnabled),
      enabled: !busy && Boolean(accessEnabled || state?.email),
      click: () => run(() => actions.setAnywhereAccess(!accessEnabled), 'Could not change Anywhere Access. Check Desktop Console for required setup or permissions.') },
    { label: state ? state.email || 'Not signed in' : 'Account unavailable', enabled: false },
    ...(state?.teamName ? [{ label: state.teamName, enabled: false }] : []),
    { type: 'separator' },
    // Quit stops Desktop. Restart to Update uses the updater's pipeline-safe
    // handoff, and the updater relaunches Desktop on the staged version.
    ...(state?.stagedUpdateVersion ? [{ label: 'Restart to Update (' + state.stagedUpdateVersion + ')', enabled: !busy,
      click: () => run(actions.restartForUpdate, 'Could not restart for the update.') }] : []),
    { label: 'Quit', click: () => app.quit() },
  ]));
}
