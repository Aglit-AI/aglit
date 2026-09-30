import { RealtimeVoiceTurnDispatcher } from './realtimeVoiceTurnDispatcher';

it('automatically dispatches successive completed spoken turns without a delegation or Send', () => {
  const dispatch = jest.fn();
  const turns = new RealtimeVoiceTurnDispatcher(dispatch);
  turns.accept('turn', 'First request', 't1');
  turns.accept('turn', 'Second request', 't2');
  expect(dispatch.mock.calls).toEqual([['First request'], ['Second request']]);
});

it.each([
  ['turn', 'delegation'],
  ['delegation', 'turn'],
] as const)('deduplicates the matching %s and %s events', (first, second) => {
  const dispatch = jest.fn();
  const turns = new RealtimeVoiceTurnDispatcher(dispatch);
  turns.accept(first, 'Same request', 'one');
  turns.accept(second, 'Same request', 'two');
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it('allows intentional identical requests on separate turns and rejects replayed event ids', () => {
  const dispatch = jest.fn();
  const turns = new RealtimeVoiceTurnDispatcher(dispatch);
  turns.accept('turn', 'Repeat this', 't1');
  turns.accept('turn', 'Repeat this', 't1');
  turns.accept('turn', 'Repeat this', 't2');
  turns.accept('delegation', 'Repeat this', 'd1');
  turns.accept('delegation', 'Repeat this', 'd2');
  expect(dispatch).toHaveBeenCalledTimes(2);
});
