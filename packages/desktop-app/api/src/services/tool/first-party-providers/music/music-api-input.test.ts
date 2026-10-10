import { test } from 'node:test';
import assert from 'node:assert/strict';
import { musicApiInput } from './music-api-input';
import { parseMusicInput } from '../../../../../../../public-api/src/worker/music-input';

test('execution metadata never enters the strict signed API body', () => {
  const body = musicApiInput({ action: 'capabilities', x_aglit_ai_tool_reason: 'Check worker',
    x_aglit_ai_risk_score: 0, __userInitiated: true });
  assert.deepEqual(body, { action: 'capabilities' });
  assert.ok(parseMusicInput(body, false));
});

test('unknown caller fields fail instead of being silently projected away', () => {
  assert.throws(() => musicApiInput({ action: 'capabilities', owner_id: 'victim' }), /Invalid music input/);
});
