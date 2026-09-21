import { buildPendingUserMessageNotice } from './pending-user-message-notice';

describe('buildPendingUserMessageNotice', () => {
  it.each([
    [false, 'A user barge-in arrived while the tool was running'],
    [true, 'A user barge-in was already waiting'],
  ])('requires an immediate speak acknowledgement (skipped=%s)', (skipped, timing) => {
    const notice = buildPendingUserMessageNotice('Please stop', skipped);

    expect(notice).toContain(timing);
    expect(notice).toContain('Immediately call p1_system with action="speak"');
    expect(notice).toContain('before any other tool or extended reasoning');
    expect(notice).toContain('[USER MESSAGE] Please stop');
  });
});
