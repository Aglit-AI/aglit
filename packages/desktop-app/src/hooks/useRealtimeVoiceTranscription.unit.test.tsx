import { act, renderHook } from '@testing-library/react';

import { useRealtimeVoiceTranscription } from './useRealtimeVoiceTranscription';

const mockPermission = jest.fn();
const mockCalls: Array<{ emit: (event: any) => void; start: jest.Mock; stop: jest.Mock }> = [];
jest.mock('../utils/mobileMicrophonePermission', () => ({
  requestMobileMicrophonePermission: () => mockPermission(),
}));
jest.mock('../utils/oauthRealtimeVoice', () => ({
  OAuthRealtimeVoice: class {
    start = jest.fn(async () => undefined);
    stop = jest.fn();
    constructor(public emit: (event: any) => void) {
      mockCalls.push(this);
    }
  },
}));
beforeEach(() => {
  mockCalls.length = 0;
  mockPermission.mockReset().mockResolvedValue(true);
});

it('uses the public realtime call without requiring a chat or remote encryption keys', async () => {
  const transcript = jest.fn();
  const view = renderHook(() => useRealtimeVoiceTranscription({ onTranscription: transcript }));
  await act(async () => {
    await view.result.current.startRecording();
  });
  expect(mockCalls[0].start).toHaveBeenCalledTimes(1);
  act(() => mockCalls[0].emit({ type: 'ready' }));
  expect(view.result.current.recordingState).toBe('recording');
  act(() => mockCalls[0].emit({ type: 'partial', text: 'unfinished' }));
  expect(transcript).not.toHaveBeenCalled();
  act(() => mockCalls[0].emit({ type: 'request', text: 'Hello Brian' }));
  expect(transcript).toHaveBeenCalledWith('Hello Brian');
  view.unmount();
  expect(mockCalls[0].stop).toHaveBeenCalledTimes(1);
});

it('does not acquire the mic when permission completes after cancellation', async () => {
  let grant!: (allowed: boolean) => void;
  mockPermission.mockReturnValue(
    new Promise<boolean>(resolve => {
      grant = resolve;
    })
  );
  const view = renderHook(() => useRealtimeVoiceTranscription({ onTranscription: jest.fn() }));
  let start!: Promise<void>;
  act(() => {
    start = view.result.current.startRecording();
  });
  act(() => view.result.current.cancelRecording());
  await act(async () => {
    grant(true);
    await start;
  });
  expect(mockCalls[0].start).not.toHaveBeenCalled();
  expect(mockCalls[0].stop).toHaveBeenCalledTimes(1);
  expect(view.result.current.recordingState).toBe('idle');
});

it('reports denied permission and releases the call without opening audio', async () => {
  mockPermission.mockResolvedValue(false);
  const view = renderHook(() => useRealtimeVoiceTranscription({ onTranscription: jest.fn() }));
  await act(async () => {
    await view.result.current.startRecording();
  });
  expect(mockCalls[0].start).not.toHaveBeenCalled();
  expect(mockCalls[0].stop).toHaveBeenCalledTimes(1);
  expect(view.result.current.error).toBe('Microphone permission is required for Voice.');
});

it('ignores late transcripts from a cancelled call and allows retry after transport errors', async () => {
  const transcript = jest.fn();
  const view = renderHook(() => useRealtimeVoiceTranscription({ onTranscription: transcript }));
  await act(async () => {
    await view.result.current.startRecording();
  });
  act(() => mockCalls[0].emit({ type: 'error', message: 'Connection failed' }));
  expect(view.result.current.error).toBe('Connection failed');
  act(() => mockCalls[0].emit({ type: 'request', text: 'Late request' }));
  expect(transcript).not.toHaveBeenCalled();
  await act(async () => {
    await view.result.current.startRecording();
  });
  expect(mockCalls).toHaveLength(2);
  expect(view.result.current.error).toBeNull();
});
