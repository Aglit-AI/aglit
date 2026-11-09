import { app, Menu, type Tray } from 'electron';

type TrayEnvironment = 'dev' | 'staging' | null;

export function setDesktopTrayIdentity(tray: Tray, environment: TrayEnvironment, details = ''): void {
  const label = environment === 'staging' ? 'STAGING' : environment === 'dev' ? 'DEV' : '';
  const scope = environment === 'staging' ? ' (STAGING)' : environment === 'dev' ? ' (Dev)' : '';
  tray.setToolTip('Aglit Computer Use' + scope + details);
  if (process.platform === 'darwin') tray.setTitle(label);
}

export function configureComputerUseTray(tray: Tray, openConsole: () => Promise<unknown>, environment: TrayEnvironment): void {
  setDesktopTrayIdentity(tray, environment);
  tray.setContextMenu(Menu.buildFromTemplate([
    ...(process.platform === 'win32' && environment === 'staging'
      ? [{ label: 'STAGING', enabled: false }, { type: 'separator' as const }]
      : []),
    { label: 'View Console', click: () => { void openConsole().catch(error => console.warn('[Tray] Failed to open desktop console:', error)); } },
    { label: 'Quit', click: () => app.quit() },
  ]));
}
