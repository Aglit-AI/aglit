import type { BrowserWindow } from 'electron';
import { createLocalHostWindowControl } from './local-host-shell-window-control';

describe('exact hidden shipped setup window control', () => {
  const entry = 'http://127.0.0.1:54321/setup/local-employee';
  const make = () => {
    const image = { toPNG: jest.fn(() => Buffer.from('pixels')) };
    const webContents = {
      isDestroyed: jest.fn(() => false),
      getURL: jest.fn(() => entry),
      capturePage: jest.fn(async () => image),
      sendInputEvent: jest.fn(),
    };
    const window = {
      isDestroyed: jest.fn(() => false),
      getContentSize: () => [1200, 850],
      webContents,
    };
    const authorize = jest.fn(async () => undefined);
    return {
      image,
      window,
      webContents,
      authorize,
      control: createLocalHostWindowControl(window as unknown as BrowserWindow, entry, authorize),
    };
  };
  it('dispatches only a complete left click to the exact owned content target', async () => {
    const { control, webContents, authorize } = make();
    await control.click(1199, 849);
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(webContents.sendInputEvent.mock.calls).toEqual([
      [{ type: 'mouseDown', x: 1199, y: 849, button: 'left', clickCount: 1 }],
      [{ type: 'mouseUp', x: 1199, y: 849, button: 'left', clickCount: 1 }],
    ]);
  });
  it('denies revoked authority, navigation, destroyed targets and invalid coordinates before input', async () => {
    const { control, authorize, webContents, window } = make();
    authorize.mockRejectedValueOnce(new Error('revoked'));
    await expect(control.click(1, 1)).rejects.toThrow('revoked');
    webContents.getURL.mockReturnValueOnce('https://foreign.test');
    await expect(control.click(1, 1)).rejects.toMatchObject({ status: 404 });
    window.isDestroyed.mockReturnValueOnce(true);
    await expect(control.click(1, 1)).rejects.toMatchObject({ status: 404 });
    webContents.isDestroyed.mockReturnValueOnce(true);
    await expect(control.click(1, 1)).rejects.toMatchObject({ status: 404 });
    for (const [x, y] of [
      [-1, 0],
      [0.5, 1],
      [1200, 1],
      [1, 850],
      [NaN, 1],
      [1, Infinity],
      [8192, 1],
    ])
      await expect(control.click(x, y)).rejects.toMatchObject({ status: 400 });
    expect(webContents.sendInputEvent).not.toHaveBeenCalled();
  });
  it('captures without showing the window and withholds pixels on capture-time revocation or navigation', async () => {
    const { control, webContents, authorize, image } = make();
    expect(await control.capture()).toBe(Buffer.from('pixels').toString('base64'));
    expect(webContents.capturePage).toHaveBeenCalledWith(undefined, { stayHidden: true });
    image.toPNG.mockClear();
    authorize.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('revoked'));
    await expect(control.capture()).rejects.toThrow('revoked');
    expect(image.toPNG).not.toHaveBeenCalled();
    webContents.getURL.mockReturnValueOnce(entry).mockReturnValueOnce('https://foreign.test');
    await expect(control.capture()).rejects.toMatchObject({ status: 404 });
    expect(image.toPNG).not.toHaveBeenCalled();
  });
});
