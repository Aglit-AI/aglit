import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canProjectHiddenTaskLaunch,
  isInternalQueuedMessageSource,
} from './hidden-user-message-projection';

test('runtime recovery cannot preempt a tool as human input, but real or unknown sources can', () => {
  for (const source of [
    'agent_coordination',
    'hidden_queued_user_message',
    'task_provider_recovery',
  ]) {
    assert.equal(isInternalQueuedMessageSource(source), true);
  }
  for (const source of ['queued_user_message', 'user_interaction', undefined, 'new-source']) {
    assert.equal(isInternalQueuedMessageSource(source), false);
  }
});

test('keeps internal coordination private, including quoted task instructions', () => {
  for (const source of [
    'agent_coordination',
    'hidden_queued_user_message',
    'task_provider_recovery',
  ]) {
    for (const content of [
      'Root bootstrap result: repository access verified.',
      'Task title: Internal review\nUser Request:\nCheck the patch',
    ]) {
      assert.equal(
        canProjectHiddenTaskLaunch({ role: 'user', content, metadata: { source } }),
        false
      );
    }
  }
});

test('never exposes completion-review instructions as the original user request', () => {
  assert.equal(
    canProjectHiddenTaskLaunch({
      role: 'user',
      content: 'User Request:\nVerify the proof',
      metadata: { completionProofFollowUp: true },
    }),
    false
  );
});

test('preserves the original ask from legacy hidden task launch scaffolding', () => {
  assert.equal(
    canProjectHiddenTaskLaunch({
      role: 'user',
      content: 'Build the feature.\nTask title: Implement delegation',
      metadata: { hiddenFromConversation: true },
    }),
    true
  );
  assert.equal(
    canProjectHiddenTaskLaunch({ role: 'user', content: 'User Request:\nImplement delegation' }),
    true
  );
});

test('does not reinterpret arbitrary hidden input or tool payloads as a user ask', () => {
  assert.equal(
    canProjectHiddenTaskLaunch({ role: 'user', content: 'Internal review result' }),
    false
  );
  assert.equal(
    canProjectHiddenTaskLaunch({ role: 'tool', content: 'Task title: Internal review' }),
    false
  );
  assert.equal(
    canProjectHiddenTaskLaunch({ role: 'user', content: { text: 'User Request:' } }),
    false
  );
});

test('projects the plain original scheduler request but not later hidden continuations', () => {
  const entry = {
    role: 'user',
    content:
      'Preserve active chats during deployment\n\nRecover interrupted work in the original conversations.',
    sequence: 1,
    metadata: {
      source: 'p1_chat',
      sourceDetail: 'background_task_execution',
      hiddenFromConversation: true,
    },
  };
  assert.equal(canProjectHiddenTaskLaunch(entry), true);
  assert.equal(canProjectHiddenTaskLaunch({ ...entry, sequence: 2 }), false);
  assert.equal(canProjectHiddenTaskLaunch({ ...entry, sequence: undefined }), false);
  assert.equal(
    canProjectHiddenTaskLaunch({
      ...entry,
      metadata: { ...entry.metadata, source: 'agent_coordination' },
    }),
    false
  );
  assert.equal(
    canProjectHiddenTaskLaunch({
      ...entry,
      metadata: { ...entry.metadata, completionProofFollowUp: true },
    }),
    false
  );
});
