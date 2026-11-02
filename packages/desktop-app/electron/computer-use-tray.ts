import { app, Menu, shell, type Tray } from 'electron';

export function configureComputerUseTray(tray: Tray): void {
  tray.setToolTip('Aglit Computer Use');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'View Console', click: () => { void shell.openExternal('https://console.aglit.ai/'); } },
    { label: 'Quit', click: () => app.quit() },
  ]));
}
