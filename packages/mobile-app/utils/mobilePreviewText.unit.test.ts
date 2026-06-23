import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeConversationPreviewText } from './mobilePreviewText';

test('filters default placeholder preview text variants', () => {
  const variants = ['Message __default__', 'Message: __default__', '__default__', 'message-default'];

  for (const variant of variants) {
    assert.equal(normalizeConversationPreviewText(variant), null);
  }
});

test('preserves real preview text', () => {
  assert.equal(normalizeConversationPreviewText('Open the dashboard'), 'Open the dashboard');
  assert.equal(normalizeConversationPreviewText('  Ready when you are.  '), 'Ready when you are.');
});
