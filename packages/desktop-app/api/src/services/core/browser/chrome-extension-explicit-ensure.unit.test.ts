import 'reflect-metadata';
import { ChromeExtensionService } from './chrome-extension-service';

describe('explicit extension setup', () => {
  const setup = (connected: boolean) => {
    const service = Object.create(ChromeExtensionService.prototype) as any;
    service.refreshAvailability = jest.fn();
    service.ensureNativeHostInstalled = jest.fn().mockResolvedValue(undefined);
    service.isExtensionAvailable = jest
      .fn()
      .mockResolvedValueOnce(connected)
      .mockResolvedValue(true);
    service.recoverAvailabilityFromConnectedNativeHost = jest.fn().mockResolvedValue(false);
    service.bootstrapChromeWindowForExtension = jest.fn().mockResolvedValue(true);
    return service;
  };
  it('opens the installed profile when a running Chrome profile picker has no connection', async () => {
    const service = setup(false);
    expect(await service.ensureExtensionConnected()).toBe(true);
    expect(service.bootstrapChromeWindowForExtension).toHaveBeenCalledWith(
      'explicit-extension-ensure',
      'about:blank'
    );
  });
  it('does not open a window when the extension is already connected', async () => {
    const service = setup(true);
    expect(await service.ensureExtensionConnected()).toBe(true);
    expect(service.bootstrapChromeWindowForExtension).not.toHaveBeenCalled();
  });
  it('preserves the requested destination', async () => {
    const service = setup(false);
    expect(await service.ensureExtensionConnected('https://app.aglit.ai/')).toBe(true);
    expect(service.bootstrapChromeWindowForExtension).toHaveBeenCalledWith(
      'explicit-extension-ensure',
      'https://app.aglit.ai/'
    );
  });
});
