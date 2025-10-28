/* eslint-disable @typescript-eslint/no-var-requires */
import { MacOSDesktopAutomation } from '../../packages/desktop-app/api/src/services/tool/first-party-providers/desktop/platforms/macos/MacOSDesktopAutomation';

jest.mock('child_process', () => {
  const actual = jest.requireActual('child_process');
  const execMock = jest.fn(
    (command: string, options?: any, callback?: (error: any, stdout: string, stderr: string) => void) => {
      let cb = callback;
      if (typeof options === 'function') {
        cb = options;
      }
      if (typeof cb !== 'function') {
        throw new Error('exec mock requires a callback');
      }
      setImmediate(() => cb?.(null, 'ok', ''));
      return {} as any;
    }
  );

  return {
    ...actual,
    exec: execMock,
  };
});

const childProcess = require('child_process');

const execMock = childProcess.exec as jest.Mock;
const originalPlatform = process.platform;

beforeAll(() => {
  Object.defineProperty(process, 'platform', {
    value: 'darwin',
    writable: false,
    enumerable: true,
    configurable: true,
  });
});

afterAll(() => {
  Object.defineProperty(process, 'platform', {
    value: originalPlatform,
    writable: false,
    enumerable: true,
    configurable: true,
  });
});

beforeEach(() => {
  execMock.mockReset();
  execMock.mockImplementation((command: string, options?: any, callback?: any) => {
    let cb = callback;
    if (typeof options === 'function') {
      cb = options;
    }
    setImmediate(() => cb?.(null, 'ok', ''));
    return {} as any;
  });
});

describe('MacOSDesktopAutomation.ensureHammerspoonRunning', () => {
  it('throttles repeated ensure calls within the cooldown window', async () => {
    const automation = new MacOSDesktopAutomation();
    (automation as any).executeAppleScript = jest.fn().mockResolvedValue('');
    (automation as any).executeHammerspoonLua = jest.fn().mockResolvedValue('ok');
    (automation as any).hammerspoonCliPath = '/mock/hs';
    (automation as any).hammerspoonAvailable = true;
    (automation as any).hasHammerspoon = jest.fn().mockResolvedValue(true);
    const ensure = (automation as any).ensureHammerspoonRunning.bind(automation) as (
      force?: boolean
    ) => Promise<void>;

    let currentTime = 1_000;
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => currentTime);

    await ensure(true);
    const openCalls = execMock.mock.calls.filter(
      call => typeof call[0] === 'string' && (call[0] as string).includes('open -g -a Hammerspoon')
    );
    expect(openCalls).toHaveLength(1);

    // Repeat immediately without force should be throttled.
    await ensure(false);
    const openCallsAfterThrottle = execMock.mock.calls.filter(
      call => typeof call[0] === 'string' && (call[0] as string).includes('open -g -a Hammerspoon')
    );
    expect(openCallsAfterThrottle).toHaveLength(1);

    // Advance beyond cooldown to allow another launch.
    currentTime += 5_000;
    await ensure(false);
    const openCallsAfterCooldown = execMock.mock.calls.filter(
      call => typeof call[0] === 'string' && (call[0] as string).includes('open -g -a Hammerspoon')
    );
    expect(openCallsAfterCooldown).toHaveLength(2);

    nowSpy.mockRestore();
  });

  it('forces a refresh when explicitly requested', async () => {
    const automation = new MacOSDesktopAutomation();
    (automation as any).executeAppleScript = jest.fn().mockResolvedValue('');
    (automation as any).executeHammerspoonLua = jest.fn().mockResolvedValue('ok');
    (automation as any).hammerspoonCliPath = '/mock/hs';
    (automation as any).hammerspoonAvailable = true;
    (automation as any).hasHammerspoon = jest.fn().mockResolvedValue(true);
    const ensure = (automation as any).ensureHammerspoonRunning.bind(automation) as (
      force?: boolean
    ) => Promise<void>;

    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(10_000);

    await ensure(true);
    await ensure(true);

    const openCalls = execMock.mock.calls.filter(
      call => typeof call[0] === 'string' && (call[0] as string).includes('open -g -a Hammerspoon')
    );
    expect(openCalls).toHaveLength(2);

    nowSpy.mockRestore();
  });
});
