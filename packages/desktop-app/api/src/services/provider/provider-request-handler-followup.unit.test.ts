/// <reference types="jest" />
/** @jest-environment node */

import { shouldQueueActiveSessionFollowUp } from './provider-request-handler';

describe('active session follow-up routing', () => {
  it('queues user barge-ins during both provider startup and active execution', () => {
    expect(
      shouldQueueActiveSessionFollowUp({
        query: 'Please change direction.',
        isRecoverySession: false,
      })
    ).toBe(true);
    expect(shouldQueueActiveSessionFollowUp({ query: '   ', isRecoverySession: false })).toBe(
      false
    );
    expect(
      shouldQueueActiveSessionFollowUp({
        query: 'Continue this existing native conversation.',
        isRecoverySession: true,
      })
    ).toBe(false);
  });
});
