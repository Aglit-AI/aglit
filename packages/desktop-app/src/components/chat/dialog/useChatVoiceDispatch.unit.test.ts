/** @jest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { useChatInputActions } from './useChatInputActions';
jest.mock('../../../stores/sessionStreamingStore', () => ({ useSessionStreamingStore: {} }));

it('restores failed spoken text to the draft without overwriting newer typing', async () => {
  let draft = '';
  const setMessage = jest.fn(update => { draft = typeof update === 'function' ? update(draft) : update; });
  const handleStream = jest.fn(async payload => { payload.onDeliveryFailure?.(); });
  const { result } = renderHook(() => useChatInputActions({
    agentId: 'mike', resolvedAgentName: 'Mike', message: '', setMessage,
    sessionId: '2558', sessionIdRef: { current: '2558' }, currentSessionId: '2558',
    showError: jest.fn(), handleStream, queueMessageToSession: jest.fn(),
  }));
  await act(async () => { await result.current.sendVoiceMessage('first spoken request'); });
  expect(draft).toBe('first spoken request');
  draft = 'newer typed draft';
  await act(async () => { await result.current.sendVoiceMessage('second spoken request'); });
  expect(draft).toBe('newer typed draft');
});
