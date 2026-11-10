import assert from 'node:assert/strict';
import test from 'node:test';
import type { SessionPausedAction } from '@aglit-ai/types';
import { deriveSessionActivityState, hasPendingNativeUserInput } from './sessionActivityState';

const question = { type: 'manual', status: 'pending', userInputRequest: { questions: [] } } as unknown as SessionPausedAction;

test('a pending native question retains Needs input when a lifecycle boolean is omitted', () => {
  const state = deriveSessionActivityState({ status: 'active', pausedAction: question });
  assert.equal(state.isAwaitingUserMessage, true);
  assert.equal(state.isNeedsAttention, true);
  assert.equal(deriveSessionActivityState({ status: 'stopped', pausedAction: question }).isAwaitingUserMessage, true);
});

test('resolved and removed native questions clear Needs input', () => {
  assert.equal(hasPendingNativeUserInput({ ...question, status: 'approved' }), false);
  assert.equal(deriveSessionActivityState({ status: 'active', pausedAction: null, awaitingUserMessage: false }).isNeedsAttention, false);
  assert.equal(deriveSessionActivityState({ status: 'ended', executionStatus: 'completed', pausedAction: question }).isAwaitingUserMessage, false);
});
