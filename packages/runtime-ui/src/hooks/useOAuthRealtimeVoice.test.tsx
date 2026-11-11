import { act, renderHook } from '@testing-library/react';
import { useOAuthRealtimeVoice } from './useOAuthRealtimeVoice';
import { MobileNativeRealtimeVoice } from '../utils/mobileNativeRealtimeVoice';

jest.mock('../utils/mobileNativeRealtimeVoice', () => ({
  MobileNativeRealtimeVoice: jest.fn().mockImplementation(function (this: object, receive) {
    Object.assign(this, {
      start: async () => receive({ type: 'ready' }),
      stop: jest.fn(),
    });
  }),
}));
jest.mock('../utils/oauthRealtimeVoice', () => ({ OAuthRealtimeVoice: jest.fn() }));
jest.mock('../utils/devVoiceDiagnostics', () => ({ reportDevVoice: jest.fn() }));
jest.mock('../stores/voiceServiceStore', () => {
  const { create } = jest.requireActual('zustand');
  return {
    useVoiceServiceStore: create((set: (state: object) => void) => ({
      activeEmployeeId: null,
      activeSessionId: null,
      setActiveAgent: (activeEmployeeId: string, activeSessionId: string) =>
        set({ activeEmployeeId, activeSessionId }),
      clearActiveAgent: () => set({ activeEmployeeId: null, activeSessionId: null }),
    })),
  };
});
jest.mock('@aglit-ai/types', () => ({
  selectProviderRealtimeVoice: () => ({ voice: 'marin' }),
}));

function pendingStart() {
  let finishRead!: () => void;
  const read = new Promise<undefined>((resolve) => {
    finishRead = () => resolve(undefined);
  });
  const options = {
    employeeId: 'employee',
    sessionId: 'chat',
    runtimeDeviceId: 'device',
    resolveProviderSettings: () => read,
  };
  const view = renderHook(useOAuthRealtimeVoice, { initialProps: options });
  let started!: Promise<void>;
  act(() => { started = view.result.current.startRecording(); });
  expect(view.result.current.recordingState).toBe('connecting');
  return { ...view, options, finish: () => act(async () => { finishRead(); await started; }) };
}

beforeEach(() => {
  Object.defineProperty(window, '__AGLIT_NATIVE_REALTIME_VOICE__', {
    configurable: true,
    value: {},
  });
});

afterEach(() => {
  Reflect.deleteProperty(window, '__AGLIT_NATIVE_REALTIME_VOICE__');
  jest.clearAllMocks();
});

it('starts native capture when refreshed chat data replaces the settings callback', async () => {
  const voice = pendingStart();
  voice.rerender({ ...voice.options, resolveProviderSettings: async () => undefined });
  await voice.finish();

  expect(MobileNativeRealtimeVoice).toHaveBeenCalledTimes(1);
  expect(voice.result.current.recordingState).toBe('recording');
  await act(async () => { await voice.result.current.stopRecording(); });
});

it('does not start native capture if the user switches chats before settings load', async () => {
  const voice = pendingStart();
  voice.rerender({ ...voice.options, sessionId: 'another-chat' });
  await voice.finish();

  expect(MobileNativeRealtimeVoice).not.toHaveBeenCalled();
  expect(voice.result.current.recordingState).toBe('idle');
});
