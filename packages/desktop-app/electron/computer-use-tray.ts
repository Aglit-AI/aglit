import { app, Menu, type Tray } from 'electron';

export function configureComputerUseTray(tray: Tray, openConsole: () => Promise<unknown>, development: boolean): void {
  tray.setToolTip(`Aglit Computer Use${development ? ' (Dev)' : ''}`);
  if (process.platform === 'darwin') tray.setTitle(development ? 'DEV' : '');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'View Console', click: () => { void openConsole().catch(error => console.warn('[Tray] Failed to open desktop console:', error)); } },
    { label: 'Quit', click: () => app.quit() },
  ]));
}
