import type { BrowserWindow } from 'electron';
import { LocalHostTargetError } from './local-host-shell-target';

/** Bound by native startup, never from caller window IDs or URLs. */
export function createLocalHostWindowControl(
  window: BrowserWindow,
  entry: string,
  authorize: () => Promise<unknown>
) {
  const assertTarget = () => {
    if (
      window.isDestroyed() ||
      window.webContents.isDestroyed() ||
      window.webContents.getURL() !== entry
    )
      throw new LocalHostTargetError(404, 'owned_setup_target_unavailable');
  };
  return {
    capture: async () => {
      await authorize();
      assertTarget();
      const image = await window.webContents.capturePage(undefined, { stayHidden: true });
      // Revocation or navigation during capture must not export its pixels.
      await authorize();
      assertTarget();
      return image.toPNG().toString('base64');
    },
    click: async (x: number, y: number) => {
      await authorize();
      assertTarget();
      const [width, height] = window.getContentSize();
      if (
        !Number.isInteger(x) ||
        !Number.isInteger(y) ||
        x < 0 ||
        y < 0 ||
        x > 8191 ||
        y > 8191 ||
        x >= width ||
        y >= height
      )
        throw new LocalHostTargetError(400, 'invalid_content_coordinate');
      // Exact webContents input only: no show/focus, OS input or arbitrary target fallback.
      window.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      window.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    },
  };
}
