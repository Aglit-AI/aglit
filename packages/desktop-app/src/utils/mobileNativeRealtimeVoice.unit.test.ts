/** @jest-environment jsdom */
import { MobileNativeRealtimeVoice } from './mobileNativeRealtimeVoice';

const mockVoiceStop = jest.fn();
jest.mock('../stores/voiceSessionStore', () => ({
  useVoiceSessionStore: { getState: () => ({ requestVoiceStop: mockVoiceStop }) },
}));

describe('native voice display ownership', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    document.body.innerHTML = '';
    mockVoiceStop.mockClear();
    Object.defineProperty(global.crypto, 'randomUUID', {
      configurable: true,
      value: () => 'owner',
    });
    jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ drawImage: jest.fn() } as any);
    jest
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/jpeg;base64,YWJj');
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });
  const video = (sessionId: string) => {
    const element = document.createElement('video');
    element.dataset.aglitVoicePreview = 'desktop';
    element.dataset.aglitVoiceAgent = 'employee';
    element.dataset.aglitVoiceSession = sessionId;
    Object.defineProperties(element, {
      readyState: { value: 2 },
      videoWidth: { value: 1280 },
      videoHeight: { value: 720 },
    });
    document.body.appendChild(element);
  };

  it('previews only the active chat desktop, throttles frames and stops all capture on End', async () => {
    const bridge = { start: jest.fn(async () => {}), stop: jest.fn(), preview: jest.fn() };
    const call = new MobileNativeRealtimeVoice(jest.fn(), bridge);
    video('other-chat');
    await call.start({ agentId: 'employee', sessionId: 'chat' });
    expect(bridge.preview).not.toHaveBeenCalled();
    video('chat');
    await jest.advanceTimersByTimeAsync(10_000);
    expect(bridge.preview).toHaveBeenCalledWith(
      'owner',
      { agentId: 'employee', sessionId: 'chat' },
      'YWJj'
    );
    call.stop();
    await jest.advanceTimersByTimeAsync(20_000);
    expect(bridge.preview).toHaveBeenCalledTimes(1);
    expect(bridge.stop).toHaveBeenCalledTimes(1);
  });

  it('ignores an old native owner ending and forwards the current Android End to this chat', async () => {
    const bridge = { start: jest.fn(async () => {}), stop: jest.fn() };
    const call = new MobileNativeRealtimeVoice(jest.fn(), bridge);
    await call.start({ agentId: 'employee', sessionId: 'chat' });
    window.dispatchEvent(
      new CustomEvent('aglitNativeRealtimeVoiceEnded', { detail: { ownerId: 'old' } })
    );
    expect(mockVoiceStop).not.toHaveBeenCalled();
    window.dispatchEvent(
      new CustomEvent('aglitNativeRealtimeVoiceEnded', { detail: { ownerId: 'owner' } })
    );
    expect(mockVoiceStop).toHaveBeenCalledWith('chat');
    expect(bridge.stop).toHaveBeenCalledTimes(1);
  });
});
