/** @jest-environment jsdom */
/// <reference types="jest" />
import { act, renderHook } from '@testing-library/react';
import { Platform, NativeEventEmitter } from 'react-native';
jest.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { addEventListener: () => ({ remove() {} }) },
  NativeModules: { MobileVoiceSessionModule: {} },
  NativeEventEmitter: jest.fn(() => ({ addListener: jest.fn(() => ({ remove() {} })) })),
}));
jest.mock('react-native-webrtc', () => ({}), { virtual: true });
jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
  deleteItemAsync: async () => {},
}));
jest.mock('expo-crypto', () => ({
  randomUUID: () => 'request-id',
  CryptoDigestAlgorithm: { SHA256: 'sha256' },
  digestStringAsync: async (value: string) => value,
}));
jest.mock('../lib/publicApiClient', () => ({ createMobilePublicApiClient: jest.fn() }));
jest.mock('../config/mobileAppConstants', () => ({
  MobileVoiceSessionModule: { updateVoiceSessionState: jest.fn(async () => true) },
}));
jest.mock('./useMobileNativeVoiceSession', () => ({
  useMobileNativeVoiceSession: () => ({
    startNativeVoiceSession: jest.fn(),
    stopNativeVoiceSession: jest.fn(),
  }),
}));
jest.mock('../voice/mobileVoiceRuntimeTransport', () => ({
  createMobileVoiceRuntimeTransport: () => ({ readConversation: jest.fn(), deliver: jest.fn() }),
}));
jest.mock('../voice/mobileRealtimeVoiceController', () => ({
  MobileRealtimeVoiceController: jest.fn(),
}));
jest.mock('../voice/mobileVoiceOutbox', () => ({ MobileVoiceOutbox: jest.fn() }));
import { MobileVoiceSessionModule } from '../config/mobileAppConstants';
import { MobileVoiceOutbox } from '../voice/mobileVoiceOutbox';
import { MobileRealtimeVoiceController } from '../voice/mobileRealtimeVoiceController';
import { useMobileOAuthRealtimeVoice } from './useMobileOAuthRealtimeVoice';
describe('native OAuth Voice shell boundary', () => {
  let start: jest.Mock,
    stop: jest.Mock,
    permission: jest.Mock,
    resolve: jest.Mock,
    inject: jest.Mock;
  let outboxDependencies: any;
  let controllerDependencies: any;
  const options = () => ({
    accountId: 'native-account',
    deviceId: 'native-device',
    workspaceId: 'native-workspace',
    webViewRef: { current: { injectJavaScript: inject } },
    requestMicrophonePermission: permission,
    apiBaseUrl: 'https://example.invalid',
    buildAuthHeaders: () => ({}),
    resolveCredentials: resolve,
    runtimeUrl: () => 'https://example.invalid',
    refreshAccessTokenSafely: async () => {},
    repairRemoteSessionAuth: async () => false,
  });
  beforeEach(() => {
    (Platform as any).OS = 'ios';
    start = jest.fn(async () => {});
    stop = jest.fn(async () => {});
    permission = jest.fn(async () => true);
    resolve = jest.fn(() => ({}));
    inject = jest.fn();
    (MobileRealtimeVoiceController as jest.Mock).mockImplementation(dependencies => {
      controllerDependencies = dependencies;
      return { start, stop };
    });
    (MobileVoiceSessionModule!.updateVoiceSessionState as jest.Mock).mockClear();
    (MobileVoiceOutbox as jest.Mock).mockImplementation(dependencies => {
      outboxDependencies = dependencies;
      return { accept: jest.fn(), resume: jest.fn(), suspend: jest.fn(), close: jest.fn() };
    });
  });
  it('uses native device/workspace and ignores caller-supplied account, keys and workspace', async () => {
    const { result, unmount } = renderHook(() => useMobileOAuthRealtimeVoice(options() as any));
    await act(async () => {
      await result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStart',
        id: '1',
        ownerId: 'owner',
        scope: {
          agentId: 'employee',
          sessionId: 'chat',
          accountId: 'spoof',
          workspaceId: 'spoof',
          privateKey: 'spoof',
        },
      } as any);
    });
    expect(start).toHaveBeenCalledWith({
      agentId: 'employee',
      sessionId: 'chat',
      deviceId: 'native-device',
      workspaceId: 'native-workspace',
    });
    expect(resolve).toHaveBeenCalledWith(start.mock.calls[0][0]);
    await act(async () => {
      await result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStop',
        ownerId: 'stale-window',
      });
    });
    const prior = stop.mock.calls.length;
    await act(async () => {
      await result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStop',
        ownerId: 'owner',
      });
    });
    expect(stop.mock.calls.length).toBe(prior + 1);
    unmount();
  });
  it('starts the native call on Android so a hidden WebView does not own audio', async () => {
    (Platform as any).OS = 'android';
    const { result, unmount } = renderHook(() => useMobileOAuthRealtimeVoice(options() as any));
    await act(async () =>
      result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStart',
        id: 'android',
        ownerId: 'owner',
        scope: { agentId: 'employee', sessionId: 'chat' },
      })
    );
    expect(permission).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith({
      agentId: 'employee',
      sessionId: 'chat',
      deviceId: 'native-device',
      workspaceId: 'native-workspace',
    });
    unmount();
  });
  it('repairs a missing native session before opening the microphone for the first chat', async () => {
    let ready = false;
    resolve.mockImplementation(() => {
      if (!ready) throw new Error('Reconnect this device before starting Voice.');
      return {};
    });
    const repair = jest.fn(async () => {
      ready = true;
      return true;
    });
    const { result, unmount } = renderHook(() =>
      useMobileOAuthRealtimeVoice({
        ...options(),
        repairRemoteSessionAuth: repair,
      } as any)
    );
    await act(async () =>
      result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStart',
        id: 'first',
        ownerId: 'owner',
        scope: { agentId: 'employee', sessionId: 'chat' },
      })
    );
    expect(repair).toHaveBeenCalledWith(
      {
        deviceId: 'native-device',
        workspaceId: 'native-workspace',
        agentId: 'employee',
        sessionId: 'chat',
      },
      'voice_start'
    );
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(permission).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    unmount();
  });
  it('keeps a failed session repair closed before microphone access', async () => {
    resolve.mockImplementation(() => {
      throw new Error('Reconnect this device before starting Voice.');
    });
    const repair = jest.fn(async () => false);
    const { result, unmount } = renderHook(() =>
      useMobileOAuthRealtimeVoice({
        ...options(),
        repairRemoteSessionAuth: repair,
      } as any)
    );
    await act(async () =>
      result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStart',
        id: 'denied',
        ownerId: 'owner',
        scope: { agentId: 'employee', sessionId: 'chat' },
      })
    );
    expect(repair).toHaveBeenCalledTimes(1);
    expect(permission).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(inject.mock.calls.at(-1)[0]).toContain('Reconnect this device');
    unmount();
  });
  it('honors Stop while session repair is pending without late microphone access', async () => {
    let finishRepair!: (ready: boolean) => void;
    let ready = false;
    resolve.mockImplementation(() => {
      if (!ready) throw new Error('Reconnect this device');
      return {};
    });
    const repair = jest.fn(
      () =>
        new Promise<boolean>(done => {
          finishRepair = done;
        })
    );
    const { result, unmount } = renderHook(() =>
      useMobileOAuthRealtimeVoice({
        ...options(),
        repairRemoteSessionAuth: repair,
      } as any)
    );
    let starting!: Promise<void>;
    await act(async () => {
      starting = result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStart',
        id: 'pending',
        ownerId: 'owner',
        scope: { agentId: 'employee', sessionId: 'chat' },
      });
      await Promise.resolve();
    });
    expect(repair).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStop',
        ownerId: 'owner',
      });
      ready = true;
      finishRepair(true);
      await starting;
    });
    expect(permission).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    unmount();
  });
  it.each(['accountId', 'deviceId', 'workspaceId'] as const)(
    'cancels pending repair when native %s changes',
    async field => {
      let finishRepair!: (ready: boolean) => void;
      let ready = false;
      resolve.mockImplementation(() => {
        if (!ready) throw new Error('Reconnect this device');
        return {};
      });
      const repair = jest.fn(
        () =>
          new Promise<boolean>(done => {
            finishRepair = done;
          })
      );
      const initial = { ...options(), repairRemoteSessionAuth: repair };
      const { result, rerender, unmount } = renderHook(
        bindings => useMobileOAuthRealtimeVoice(bindings as any),
        { initialProps: initial }
      );
      let starting!: Promise<void>;
      await act(async () => {
        starting = result.current.handleNativeRealtimeVoiceMessage({
          type: 'nativeRealtimeVoiceStart',
          id: 'changed',
          ownerId: 'owner',
          scope: { agentId: 'employee', sessionId: 'chat' },
        });
        await Promise.resolve();
      });
      expect(repair).toHaveBeenCalledTimes(1);
      rerender({ ...initial, [field]: 'other' });
      await act(async () => {
        ready = true;
        finishRepair(true);
        await starting;
      });
      expect(permission).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
      unmount();
    }
  );
  it('accepts bounded previews only from the current voice owner and exact chat', async () => {
    const { result, unmount } = renderHook(() => useMobileOAuthRealtimeVoice(options() as any));
    await act(async () =>
      result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStart',
        ownerId: 'owner',
        scope: { agentId: 'employee', sessionId: 'chat' },
      })
    );
    const preview = {
      type: 'nativeRealtimeVoicePreview',
      ownerId: 'owner',
      scope: { agentId: 'employee', sessionId: 'chat' },
      jpeg: 'YWJj',
    };
    await act(async () => {
      await result.current.handleNativeRealtimeVoiceMessage({ ...preview, ownerId: 'stale' });
      await result.current.handleNativeRealtimeVoiceMessage({
        ...preview,
        scope: { agentId: 'employee', sessionId: 'other' },
      });
      await result.current.handleNativeRealtimeVoiceMessage({
        ...preview,
        jpeg: 'a'.repeat(150001),
      });
    });
    expect(MobileVoiceSessionModule!.updateVoiceSessionState).not.toHaveBeenCalled();
    await act(async () => {
      await result.current.handleNativeRealtimeVoiceMessage(preview);
      await result.current.handleNativeRealtimeVoiceMessage(preview);
    });
    expect(MobileVoiceSessionModule!.updateVoiceSessionState).toHaveBeenCalledTimes(1);
    expect(MobileVoiceSessionModule!.updateVoiceSessionState).toHaveBeenCalledWith({
      sessionId: 'chat',
      speaking: false,
      previewJpeg: 'YWJj',
    });
    unmount();
  });
  it('ends the native microphone from Android End only for the active chat', async () => {
    const { result, unmount } = renderHook(() => useMobileOAuthRealtimeVoice(options() as any));
    await act(async () =>
      result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStart',
        ownerId: 'owner',
        scope: { agentId: 'employee', sessionId: 'chat' },
      })
    );
    const listeners = (NativeEventEmitter as jest.Mock).mock.results.at(-1)!.value.addListener;
    const listener = listeners.mock.calls[0][1];
    const stops = stop.mock.calls.length;
    await act(async () => listener({ type: 'voice_session_stopped', sessionId: 'other' }));
    expect(stop).toHaveBeenCalledTimes(stops);
    await act(async () => listener({ type: 'voice_session_stopped', sessionId: 'chat' }));
    expect(stop).toHaveBeenCalledTimes(stops + 1);
    expect(inject.mock.calls.at(-1)[0]).toContain('aglitNativeRealtimeVoiceEnded');
    unmount();
  });
  it('rejects a different device before microphone permission or native start', async () => {
    const { result, unmount } = renderHook(() => useMobileOAuthRealtimeVoice(options() as any));
    await act(async () => {
      await result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStart',
        id: '2',
        ownerId: 'owner',
        scope: { agentId: 'employee', sessionId: 'chat', deviceId: 'other-device' },
      });
    });
    expect(start).not.toHaveBeenCalled();
    expect(permission).not.toHaveBeenCalled();
    expect(inject.mock.calls.at(-1)[0]).toContain('authenticated chat');
    unmount();
  });
  it('honors Stop during permission acquisition and never starts late capture', async () => {
    let grant!: (result: boolean) => void;
    permission.mockImplementation(
      () =>
        new Promise<boolean>(resolvePermission => {
          grant = resolvePermission;
        })
    );
    const { result, unmount } = renderHook(() => useMobileOAuthRealtimeVoice(options() as any));
    let starting!: Promise<void>;
    await act(async () => {
      starting = result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStart',
        id: '3',
        ownerId: 'owner',
        scope: { agentId: 'employee', sessionId: 'chat' },
      });
      await Promise.resolve();
    });
    await act(async () => {
      await result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStop',
        ownerId: 'owner',
      });
      grant(true);
      await starting;
    });
    expect(start).not.toHaveBeenCalled();
    unmount();
  });
  it('keeps a newer microphone owner when a saved older chat fails, but stops on its own failure', async () => {
    const { result, unmount } = renderHook(() => useMobileOAuthRealtimeVoice(options() as any));
    for (const sessionId of ['old-chat', 'new-chat']) {
      await act(async () => {
        await result.current.handleNativeRealtimeVoiceMessage({
          type: 'nativeRealtimeVoiceStart',
          id: sessionId,
          ownerId: sessionId,
          scope: { agentId: 'employee', sessionId },
        });
      });
    }
    const stops = stop.mock.calls.length;
    const displays = inject.mock.calls.length;
    const turn = (sessionId: string, accountId = 'native-account') => ({
      accountId,
      clientMessageId: sessionId,
      text: 'Saved fictional request',
      createdAt: 1,
      scope: {
        deviceId: 'native-device',
        workspaceId: 'native-workspace',
        agentId: 'employee',
        sessionId,
      },
    });
    await act(async () => {
      outboxDependencies.onError(
        Object.assign(new Error('old revoked'), { status: 403 }),
        turn('old-chat')
      );
      outboxDependencies.onError(
        Object.assign(new Error('old account'), { status: 401 }),
        turn('new-chat', 'other-account')
      );
    });
    expect(stop).toHaveBeenCalledTimes(stops);
    expect(inject).toHaveBeenCalledTimes(displays);
    await act(async () => {
      outboxDependencies.onError(
        Object.assign(new Error('current revoked'), { status: 403 }),
        turn('new-chat')
      );
    });
    expect(stop).toHaveBeenCalledTimes(stops + 1);
    expect(inject.mock.calls.at(-1)[0]).toContain('Voice request is saved');
    unmount();
  });

  it('keeps listening through unconfirmed delivery and later speech in the same call', async () => {
    const { result, unmount } = renderHook(() => useMobileOAuthRealtimeVoice(options() as any));
    await act(async () => {
      await result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStart',
        ownerId: 'owner',
        scope: { agentId: 'employee', sessionId: 'chat' },
      });
      controllerDependencies.onEvent({ type: 'ready' });
    });
    const stops = stop.mock.calls.length;
    const turn = {
      accountId: 'native-account',
      clientMessageId: 'first-turn',
      text: 'First request',
      createdAt: 1,
      scope: {
        deviceId: 'native-device',
        workspaceId: 'native-workspace',
        agentId: 'employee',
        sessionId: 'chat',
      },
    };
    await act(async () => {
      for (const error of [
        Object.assign(new Error('Receipt pending'), { status: 502 }),
        Object.assign(new Error('Unavailable'), { status: 503 }),
        new TypeError('Network request failed'),
      ])
        outboxDependencies.onError(error, turn);
      controllerDependencies.onEvent({ type: 'partial', text: 'Second request' });
    });
    expect(stop).toHaveBeenCalledTimes(stops);
    expect(inject.mock.calls.map(call => call[0]).join('\n')).not.toContain(
      'Voice request is saved'
    );
    expect(inject.mock.calls.at(-1)[0]).toContain('Second request');
    await act(async () => {
      await result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStop',
        ownerId: 'owner',
      });
    });
    expect(stop).toHaveBeenCalledTimes(stops + 1);
    unmount();
  });

  it('updates native activity while WebView is unavailable and ignores late events after Stop', async () => {
    const selected = options();
    const { result, unmount } = renderHook(() => useMobileOAuthRealtimeVoice(selected as any));
    await act(async () => {
      await result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStart',
        ownerId: 'owner',
        scope: { agentId: 'employee', sessionId: 'chat' },
      });
    });
    selected.webViewRef.current = null as any;
    await act(async () => {
      controllerDependencies.onEvent({ type: 'ready' });
      controllerDependencies.onEvent({ type: 'speaking', active: true });
      controllerDependencies.onEvent({ type: 'speaking', active: false });
    });
    expect(MobileVoiceSessionModule!.updateVoiceSessionState).toHaveBeenNthCalledWith(1, {
      sessionId: 'chat',
      speaking: false,
    });
    expect(MobileVoiceSessionModule!.updateVoiceSessionState).toHaveBeenNthCalledWith(2, {
      sessionId: 'chat',
      speaking: true,
    });
    expect(MobileVoiceSessionModule!.updateVoiceSessionState).toHaveBeenNthCalledWith(3, {
      sessionId: 'chat',
      speaking: false,
    });
    await act(async () => {
      await result.current.handleNativeRealtimeVoiceMessage({
        type: 'nativeRealtimeVoiceStop',
        ownerId: 'owner',
      });
      controllerDependencies.onEvent({ type: 'ready' });
    });
    expect(MobileVoiceSessionModule!.updateVoiceSessionState).toHaveBeenCalledTimes(3);
    unmount();
  });
});
