import type { Tray } from 'electron';

type TrayEnvironment = 'dev' | 'staging' | null;

export function setDesktopTrayIdentity(tray: Tray, environment: TrayEnvironment, details = ''): void {
  const label = environment === 'staging' ? 'STAGING' : environment === 'dev' ? 'DEV' : '';
  const scope = environment === 'staging' ? ' (STAGING)' : environment === 'dev' ? ' (Dev)' : '';
  tray.setToolTip('Aglit Computer Use' + scope + details);
  if (process.platform === 'darwin') tray.setTitle(label);
}
