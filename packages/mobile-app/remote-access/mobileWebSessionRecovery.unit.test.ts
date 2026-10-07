import { useMobileWebSessionRecovery } from '../hooks/useMobileWebSessionRecovery';
import { injectSafeMobileJavaScript } from '../utils/mobileInjectedJavaScript';

let cleanup: (() => void) | undefined;
jest.mock('react', () => ({
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => () => void) => {
    cleanup = effect();
  },
}));
jest.mock('../utils/mobileInjectedJavaScript', () => ({ injectSafeMobileJavaScript: jest.fn() }));

describe('native requests to shared WebView recovery', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
  });
  afterEach(() => {
    cleanup?.();
    jest.useRealTimers();
  });
  const create = (repair?: (deviceId: string, reason: string) => Promise<boolean>) => {
    const coordinator = useMobileWebSessionRecovery({ current: { injectJavaScript: jest.fn() } });
    const document = {
      __aglitRepairRemoteSession: repair,
      ReactNativeWebView: { postMessage: (json: string) => coordinator.receive(JSON.parse(json)) },
    };
    (injectSafeMobileJavaScript as jest.Mock).mockImplementation((_view, _label, script) => {
      new Function('window', script)(document);
    });
    return coordinator;
  };
  it('allows native fallback only when the shared runtime is absent', async () => {
    await expect(create().request('phone', 'expired')).resolves.toBeNull();
  });
  it('routes native Voice to shared repair with its selected device and reason', async () => {
    const repair = jest.fn().mockResolvedValue(true);
    await expect(create(repair).request('phone', 'client_key_mismatch')).resolves.toBe(true);
    expect(repair).toHaveBeenCalledWith('phone', 'client_key_mismatch');
    expect(jest.getTimerCount()).toBe(0);
  });
  it('does not start a competing native repair after shared repair fails', async () => {
    await expect(
      create(async () => {
        throw new Error('offline');
      }).request('phone', 'expired')
    ).resolves.toBe(false);
  });
  it('does not authorize native fallback while a document is stalled', async () => {
    const request = create(() => new Promise(() => {})).request('phone', 'expired');
    jest.advanceTimersByTime(20_000);
    await expect(request).resolves.toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });
  it('settles outstanding work on unmount', async () => {
    const request = create(() => new Promise(() => {})).request('phone', 'expired');
    cleanup?.();
    await expect(request).resolves.toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });
});
