import { fireEvent, render, waitFor } from '@testing-library/react';
import type { NativeUserInputRequest, SessionPausedAction } from '@aglit-ai/types';
import { NativeUserInputCard } from './NativeUserInputCard';
import { clearAnsweredNativeInput, getPendingNativeInput, NativeInputClosedError, replyToNativeInput } from './nativeUserInputReply';
import { useSessionConversationStore } from '../../stores/sessionConversationStore';
import { useSessionStreamingStore } from '../../stores/sessionStreamingStore';
import { getRuntimeAPI } from '../../api/runtime-api';

jest.mock('../../api/runtime-api', () => ({ getRuntimeAPI: jest.fn() }));
jest.mock('../../stores/sessionConversationStore', () => ({ useSessionConversationStore: { getState: jest.fn() } }));
jest.mock('../../stores/sessionStreamingStore', () => ({ useSessionStreamingStore: { getState: jest.fn() } }));

const getConversation = jest.fn();
const updateConversation = jest.fn();
const clearPausedAction = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  getConversation.mockReturnValue(null);
  jest.mocked(useSessionConversationStore.getState).mockReturnValue({ getConversation, updateConversation } as any);
  jest.mocked(useSessionStreamingStore.getState).mockReturnValue({ clearPausedAction } as any);
});

const request: NativeUserInputRequest = {
  threadId: 'thread', turnId: 'turn', itemId: 'question', isBlocking: true,
  questions: [{
    id: 'day', header: 'Schedule', question: 'Which day?', isOther: true,
    options: [{ label: 'Monday', description: 'Start of the week' }],
  }],
};

it('submits a choice immediately and clears the card', async () => {
  const onAnswer = jest.fn().mockResolvedValue(undefined);
  const view = render(<NativeUserInputCard request={request} onAnswer={onAnswer} />);
  expect(view.queryByRole('textbox')).toBeNull();
  expect(view.getByText('Or reply in chat.')).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: 'Monday' }));
  expect(onAnswer).toHaveBeenCalledTimes(1);
  expect(onAnswer).toHaveBeenCalledWith({ day: { answers: ['Monday'] } });
  await waitFor(() => expect(view.queryByTestId('native-user-input-card')).toBeNull());
});

it('sends a custom reply to the original scoped request', async () => {
  const approvePendingTool = jest.fn().mockResolvedValue({ success: true });
  jest.mocked(getRuntimeAPI).mockReturnValue({ approvePendingTool } as unknown as ReturnType<typeof getRuntimeAPI>);
  const action: SessionPausedAction = {
    id: 'pending', type: 'manual', status: 'pending', createdAt: new Date(),
    employeeId: 'employee', sessionId: 'chat', userInputRequest: request,
  };
  const conversation = { id: 'chat', employeeId: 'employee', pausedAction: action, messages: [], sessionContext: { awaitingUserMessage: true } };
  getConversation.mockReturnValue(conversation);
  expect(getPendingNativeInput(action, 'another-chat', 'employee')).toBeUndefined();
  await replyToNativeInput(getPendingNativeInput(action, 'chat', 'employee'), 'Tuesday afternoon', 'device');
  expect(approvePendingTool).toHaveBeenCalledTimes(1);
  expect(approvePendingTool).toHaveBeenCalledWith('pending', {
    employeeId: 'employee', sessionId: 'chat', ownerScope: { deviceId: 'device', employeeId: 'employee' },
    userInputAnswers: { day: { answers: ['Tuesday afternoon'] } },
  });
  expect(getConversation).toHaveBeenCalledWith('chat', { deviceId: 'device', employeeId: 'employee' });
  expect(updateConversation).toHaveBeenCalledWith('chat', {
    ...conversation, pausedAction: null, sessionContext: { awaitingUserMessage: false, hasPendingApproval: false },
  });
  expect(clearPausedAction).toHaveBeenCalledWith('chat', 'pending');
  // An answer must never clear a newer question that arrived while it was sending.
  updateConversation.mockClear();
  getConversation.mockReturnValue({ ...conversation, pausedAction: { ...action, id: 'new-question' } });
  clearAnsweredNativeInput(action, 'device');
  expect(updateConversation).not.toHaveBeenCalled();
  const secretRequest = { ...request, questions: [{ ...request.questions[0], isSecret: true }] };
  expect(replyToNativeInput({ ...action, userInputRequest: secretRequest }, 'private', 'device')).toBeUndefined();
  expect(approvePendingTool).toHaveBeenCalledTimes(1);
});

it.each([
  () => Promise.resolve({ success: true, result: { success: true, alreadyResolved: true } }),
  () => Promise.reject(new Error('The original native question is no longer waiting')),
])('rejects an expired answer and clears only its question', async respond => {
  const approvePendingTool = jest.fn().mockImplementation(respond);
  jest.mocked(getRuntimeAPI).mockReturnValue({ approvePendingTool } as unknown as ReturnType<typeof getRuntimeAPI>);
  const action: SessionPausedAction = {
    id: 'expired', type: 'manual', status: 'pending', createdAt: new Date(),
    employeeId: 'employee', sessionId: 'chat', userInputRequest: request,
  };
  await expect(replyToNativeInput(action, 'Tuesday', 'device')).rejects.toBeInstanceOf(NativeInputClosedError);
  expect(approvePendingTool).toHaveBeenCalledTimes(1);
  expect(clearPausedAction).toHaveBeenCalledWith('chat', 'expired');
});

it('does not clear a question when an answer is denied', async () => {
  const failure = Object.assign(new Error('Wrong chat scope'), { status: 403 });
  const approvePendingTool = jest.fn().mockRejectedValue(failure);
  jest.mocked(getRuntimeAPI).mockReturnValue({ approvePendingTool } as unknown as ReturnType<typeof getRuntimeAPI>);
  const action: SessionPausedAction = {
    id: 'pending', type: 'manual', status: 'pending', createdAt: new Date(),
    employeeId: 'employee', sessionId: 'chat', userInputRequest: request,
  };
  await expect(replyToNativeInput(action, 'Tuesday', 'device')).rejects.toBe(failure);
  expect(clearPausedAction).not.toHaveBeenCalled();
});
