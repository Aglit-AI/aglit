import { app, type BrowserWindow } from 'electron';

type WindowOwner = {
  getWindow: () => BrowserWindow | null;
  createWindow: () => Promise<void>;
  focusWindow: () => void;
};

/** Change only the local shell. Capture, account and remote access stay owned by the runtime. */
export async function setComputerUseWindowMode(mode: 'headless' | 'headed', owner: WindowOwner): Promise<void> {
  if (mode === 'headed') {
    const window = owner.getWindow();
    if (!window || window.isDestroyed()) await owner.createWindow();
    if (process.platform === 'darwin') {
      app.setActivationPolicy('regular');
      app.dock?.show();
    }
    owner.focusWindow();
  } else {
    const window = owner.getWindow();
    if (window && !window.isDestroyed()) window.hide();
    if (process.platform === 'darwin') {
      app.dock?.hide();
      app.setActivationPolicy('accessory');
    }
  }
}
