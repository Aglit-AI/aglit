/// <reference types="jest" />

jest.mock('../../../../../core/desktop/macos-webrtc-input-worker', () => ({
  dispatchMacWebRtcInput: jest.fn(async () => undefined),
}));

import { dispatchMacWebRtcInput } from '../../../../../core/desktop/macos-webrtc-input-worker';
import { MacOSDesktopAutomation } from './MacOSDesktopAutomation';

const originalPlatform = process.platform;

const setProcessPlatform = (platform: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true,
  });
};

describe('MacOSDesktopAutomation native input helper routing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setProcessPlatform('darwin');
  });

  afterAll(() => {
    setProcessPlatform(originalPlatform);
  });

  it('routes clicks through the native input helper', async () => {
    const automation = new MacOSDesktopAutomation();

    await automation.click(12.4, 33.6, 'left');

    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      { type: 'click', x: 12, y: 34, clickType: 'left' },
      undefined,
      undefined
    );
    expect(automation.getAutomationMethod()).toBe('macos_input_helper');
  });

  it('routes live mouse drag updates fire-and-forget through the native input helper', async () => {
    const automation = new MacOSDesktopAutomation();

    await automation.mouseDrag(40.2, 55.7, 'left');

    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      { type: 'mouseDrag', x: 40, y: 56, clickType: 'left' },
      undefined,
      { waitForResponse: false }
    );
  });

  it('routes full drag actions through the native input helper', async () => {
    const automation = new MacOSDesktopAutomation();

    await automation.drag(10.1, 20.2, 80.8, 120.9);

    expect(dispatchMacWebRtcInput).toHaveBeenCalledWith(
      { type: 'drag', fromX: 10, fromY: 20, toX: 81, toY: 121 },
      undefined,
      undefined
    );
  });

  it('falls back to the existing Swift drag path if the native input helper fails', async () => {
    (dispatchMacWebRtcInput as jest.Mock).mockRejectedValueOnce(new Error('helper unavailable'));
    const automation = new MacOSDesktopAutomation();
    const runSwift = jest
      .spyOn(automation as any, 'runSwift')
      .mockResolvedValue('OK');

    await automation.drag(10, 20, 80, 120);

    expect(runSwift).toHaveBeenCalled();
    expect(automation.getAutomationMethod()).toBe('applescript');
  });
});
