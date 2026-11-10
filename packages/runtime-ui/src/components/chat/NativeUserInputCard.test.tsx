import { fireEvent, render, waitFor } from '@testing-library/react';
import type { NativeUserInputRequest, SessionPausedAction } from '@aglit-ai/types';
import { NativeUserInputCard } from './NativeUserInputCard';
import { getPendingNativeInput, replyToNativeInput } from './nativeUserInputReply';
import { getRuntimeAPI } from '../../api/runtime-api';

jest.mock('../../api/runtime-api', () => ({ getRuntimeAPI: jest.fn() }));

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
  expect(getPendingNativeInput(action, 'another-chat', 'employee')).toBeUndefined();
  await replyToNativeInput(getPendingNativeInput(action, 'chat', 'employee'), 'Tuesday afternoon', 'device');
  expect(approvePendingTool).toHaveBeenCalledTimes(1);
  expect(approvePendingTool).toHaveBeenCalledWith('pending', {
    employeeId: 'employee', sessionId: 'chat', ownerScope: { deviceId: 'device', employeeId: 'employee' },
    userInputAnswers: { day: { answers: ['Tuesday afternoon'] } },
  });
  const secretRequest = { ...request, questions: [{ ...request.questions[0], isSecret: true }] };
  expect(replyToNativeInput({ ...action, userInputRequest: secretRequest }, 'private', 'device')).toBeUndefined();
  expect(approvePendingTool).toHaveBeenCalledTimes(1);
});
