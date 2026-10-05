/** @jest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
jest.mock('../config/app-execution-context', () => ({ isElectronDesktopContext: () => true }));
jest.mock('./useVoiceService', () => ({ useVoiceService: jest.fn(() => ({})) }));
jest.mock('../utils/oauthRealtimeVoice', () => ({ OAuthRealtimeVoice: jest.fn() }));
jest.mock('../stores/voiceServiceStore', () => {
  const { create } = require('zustand');
  const store = create((set: any) => ({
    activeAgentId: null,
    activeSessionId: null,
    setActiveAgent: (activeAgentId: string, activeSessionId: string) =>
      set({ activeAgentId, activeSessionId }),
    clearActiveAgent: () => set({ activeAgentId: null, activeSessionId: null }),
  }));
  return { useVoiceServiceStore: store };
});
import { OAuthRealtimeVoice } from '../utils/oauthRealtimeVoice';
import { useOAuthRealtimeVoice } from './useOAuthRealtimeVoice';
import { useVoiceServiceStore } from '../stores/voiceServiceStore';
import { resolveChatVoiceSessionScope } from '../components/chat/dialog/resolveChatVoiceSessionScope';
import { useVoiceService } from './useVoiceService';
import { selectEmployeeRealtimeVoice, OPENAI_CODEX_REALTIME_VOICE_CATALOG } from '@aglit-ai/types';

describe('voice recognition to chat callback', () => {
  let calls: any[];
  beforeEach(() => {
    calls = [];
    delete window.__AGLIT_NATIVE_REALTIME_VOICE__;
    (OAuthRealtimeVoice as jest.Mock).mockImplementation((emit: any, settings: any) => {
      const call = {
        emit,
        start: jest.fn().mockResolvedValue(undefined),
        stop: jest.fn(),
        speak: jest.fn(),
        voice: selectEmployeeRealtimeVoice(settings, OPENAI_CODEX_REALTIME_VOICE_CATALOG).voice,
      };
      calls.push(call);
      return call;
    });
  });
  it('keeps native audio on hidden pages while native owns dispatch and reply playback', async () => {
    const bridge = { start: jest.fn(async () => {}), stop: jest.fn() };
    window.__AGLIT_NATIVE_REALTIME_VOICE__ = bridge;
    const uuid = jest
      .spyOn(crypto, 'randomUUID')
      .mockReturnValue('00000000-0000-4000-8000-000000000001');
    const send = jest.fn(),
      preview = jest.fn();
    const { result, unmount } = renderHook(() =>
      useOAuthRealtimeVoice({
        agentId: 'employee',
        sessionId: 'chat-one',
        deviceId: 'device',
        onRealtimeTurn: send,
        onRealtimeTranscript: preview,
      })
    );
    await act(async () => {
      await result.current.startRecording();
    });
    expect(calls).toHaveLength(0);
    expect(bridge.start).toHaveBeenCalledWith(expect.any(String), {
      agentId: 'employee',
      sessionId: 'chat-one',
      voice: 'sol',
    });
    const ownerId = bridge.start.mock.calls[0][0];
    act(() => {
      window.dispatchEvent(
        new CustomEvent('aglitNativeRealtimeVoiceEvent', {
          detail: { ownerId, event: { type: 'ready' } },
        })
      );
      window.dispatchEvent(
        new CustomEvent('aglitNativeRealtimeVoiceEvent', {
          detail: { ownerId: 'other-window', event: { type: 'request', text: 'wrong chat' } },
        })
      );
      window.dispatchEvent(
        new CustomEvent('aglitNativeRealtimeVoiceEvent', {
          detail: { ownerId, event: { type: 'request', text: 'Native completed turn' } },
        })
      );
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pagehide'));
      result.current.speakText('Native already owns this reply');
    });
    expect(result.current.recordingState).toBe('recording');
    expect(bridge.stop).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(preview.mock.calls).toEqual([['Native completed turn']]);
    await act(async () => {
      await result.current.stopRecording();
    });
    expect(bridge.stop).toHaveBeenCalledTimes(1);
    expect(bridge.stop).toHaveBeenCalledWith(ownerId);
    unmount();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    delete window.__AGLIT_NATIVE_REALTIME_VOICE__;
    uuid.mockRestore();
  });
  it.each([
    [{ voiceGender: 'feminine' }, undefined, 'juniper'],
    [{ voiceGender: 'masculine' }, undefined, 'cove'],
    [{}, undefined, 'sol'],
    [{ voiceGender: 'masculine', realtimeVoice: 'maple' }, undefined, 'maple'],
    [{ voiceGender: 'feminine' }, 'ember', 'ember'],
  ])('passes current employee preferences to desktop realtime calls', async (settings, override, voice) => {
    const { result, unmount } = renderHook(() => useOAuthRealtimeVoice({
      agentId: 'employee', sessionId: 'chat-one',
      providerSettings: settings as any, ttsVoiceOverride: override,
    }));
    await act(async () => { await result.current.startRecording(); });
    expect(calls[0].voice).toBe(voice);
    expect(useVoiceService).not.toHaveBeenCalled();
    unmount();
  });
  it('passes resolved employee gender to the native bridge without granting scope access', async () => {
    const bridge = { start: jest.fn(async () => {}), stop: jest.fn() };
    window.__AGLIT_NATIVE_REALTIME_VOICE__ = bridge;
    const uuid = jest.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000001');
    const { result, unmount } = renderHook(() => useOAuthRealtimeVoice({
      agentId: 'employee', sessionId: 'chat-one', providerSettings: { voiceGender: 'masculine' },
    }));
    await act(async () => { await result.current.startRecording(); });
    expect(bridge.start).toHaveBeenCalledWith(expect.any(String), {
      agentId: 'employee', sessionId: 'chat-one', voice: 'cove',
    });
    unmount();
    uuid.mockRestore();
  });
  it('rejects unsupported settings before claiming a microphone', async () => {
    const { result, unmount } = renderHook(() => useOAuthRealtimeVoice({
      agentId: 'employee', sessionId: 'chat-one', providerSettings: { realtimeVoice: 'marin' },
    }));
    await act(async () => { await expect(result.current.startRecording()).rejects.toThrow(/not supported/); });
    expect(calls).toHaveLength(0);
    expect(result.current.recordingState).toBe('idle');
    unmount();
  });
  it('does not dispatch partial speech and delivers successive completed turns to the current chat handler', async () => {
    const first = jest.fn(),
      updated = jest.fn(),
      partial = jest.fn();
    const { result, rerender, unmount } = renderHook(
      ({ handler }) =>
        useOAuthRealtimeVoice({
          agentId: 'employee',
          sessionId: 'chat-one',
          onTranscription: handler,
          onPartialTranscription: partial,
        }),
      { initialProps: { handler: first } }
    );
    await act(async () => {
      await result.current.startRecording();
    });
    act(() => {
      calls[0].emit({ type: 'partial', text: 'Unfinished request' });
    });
    expect(first).not.toHaveBeenCalled();
    expect(partial).toHaveBeenCalledWith('Unfinished request');
    act(() => {
      calls[0].emit({ type: 'request', text: 'First completed request' });
    });
    expect(first).toHaveBeenCalledWith('First completed request');
    rerender({ handler: updated });
    act(() => {
      calls[0].emit({ type: 'request', text: 'Second completed request' });
    });
    expect(updated).toHaveBeenCalledWith('Second completed request');
    unmount();
    expect(calls[0].stop).toHaveBeenCalled();
  });
  it('keeps a call and both completed messages in its window while other chat windows rerender', async () => {
    const mikeHandler = jest.fn(),
      otherMikeHandler = jest.fn(),
      millyHandler = jest.fn();
    const windows = renderHook(() => {
      const activeVoiceSessionId = useVoiceServiceStore(state => state.activeSessionId);
      const activeVoiceAgentId = useVoiceServiceStore(state => state.activeAgentId);
      const chat = (
        agentId: string,
        concreteChatSessionId: string,
        onTranscription: jest.Mock
      ) => ({
        agentId,
        sessionId: resolveChatVoiceSessionScope({
          agentId,
          concreteChatSessionId,
          activeVoiceSessionId,
          activeVoiceAgentId,
          isLocalDesktop: false,
          decoupleStreamSession: false,
        }),
        onTranscription,
      });
      return {
        mike: useOAuthRealtimeVoice(chat('mike', '2558', mikeHandler)),
        otherMike: useOAuthRealtimeVoice(chat('mike', '2568', otherMikeHandler)),
        milly: useOAuthRealtimeVoice(chat('milly', 'demo', millyHandler)),
      };
    });
    await act(async () => {
      await windows.result.current.mike.startRecording();
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].stop).not.toHaveBeenCalled();
    act(() => {
      calls[0].emit({ type: 'request', text: 'First spoken message' });
      calls[0].emit({ type: 'request', text: 'Second spoken message' });
    });
    expect(mikeHandler.mock.calls).toEqual([['First spoken message'], ['Second spoken message']]);
    expect(otherMikeHandler).not.toHaveBeenCalled();
    expect(millyHandler).not.toHaveBeenCalled();
    expect(calls[0].stop).not.toHaveBeenCalled();
    windows.unmount();
  });
  it('uses the dedicated OpenAI pipeline for repeated completed turns and display-only partials', async () => {
    const legacy = jest.fn(),
      legacyPartial = jest.fn(),
      turn = jest.fn(),
      preview = jest.fn();
    const { result, unmount } = renderHook(() =>
      useOAuthRealtimeVoice({
        agentId: 'mike',
        sessionId: '2558',
        onTranscription: legacy,
        onPartialTranscription: legacyPartial,
        onRealtimeTurn: turn,
        onRealtimeTranscript: preview,
      })
    );
    await act(async () => {
      await result.current.startRecording();
    });
    act(() => {
      calls[0].emit({ type: 'partial', text: 'Continue' });
      calls[0].emit({ type: 'request', text: 'Continue the task' });
      calls[0].emit({ type: 'request', text: 'Continue the task' });
    });
    expect(preview).toHaveBeenCalledWith('Continue');
    expect(turn.mock.calls).toEqual([['Continue the task'], ['Continue the task']]);
    expect(legacy).not.toHaveBeenCalled();
    expect(legacyPartial).not.toHaveBeenCalled();
    unmount();
  });
  it('releases the previous microphone before opening another chat and rejects its late events', async () => {
    const firstHandler = jest.fn(),
      secondHandler = jest.fn();
    const first = renderHook(() =>
      useOAuthRealtimeVoice({
        agentId: 'employee',
        sessionId: 'one',
        onTranscription: firstHandler,
      })
    );
    const second = renderHook(() =>
      useOAuthRealtimeVoice({
        agentId: 'employee',
        sessionId: 'two',
        onTranscription: secondHandler,
      })
    );
    await act(async () => {
      await first.result.current.startRecording();
    });
    await act(async () => {
      await second.result.current.startRecording();
    });
    expect(calls[0].stop.mock.invocationCallOrder[0]).toBeLessThan(
      calls[1].start.mock.invocationCallOrder[0]
    );
    act(() => {
      calls[0].emit({ type: 'request', text: 'Stale request' });
      calls[1].emit({ type: 'request', text: 'Current request' });
    });
    expect(firstHandler).not.toHaveBeenCalled();
    expect(secondHandler).toHaveBeenCalledWith('Current request');
    first.unmount();
    second.unmount();
  });
});
