import assert from 'node:assert/strict';
import test from 'node:test';
import { foregroundDeadline, createMobileWebViewLivenessRecovery } from '../utils/mobileWebViewLivenessRecovery.ts';

for (const delay of [10_000, 60_000]) {
  test(`background time cannot expire a ${delay}ms WebView deadline`, t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let listener;
    let failures = 0;
    const app = {
      currentState: 'background',
      addEventListener(type, callback) {
        assert.equal(type, 'change');
        listener = callback;
        return { remove() { listener = undefined; } };
      },
    };
    const change = state => listener(app.currentState = state);
    const dispose = foregroundDeadline(app, delay, () => failures++);
    t.mock.timers.tick(delay * 2);
    change('active');
    t.mock.timers.tick(delay - 1);
    change('inactive');
    t.mock.timers.tick(delay);
    change('active');
    t.mock.timers.tick(delay - 1);
    assert.equal(failures, 0);
    change('active');
    t.mock.timers.tick(1);
    assert.equal(failures, 1);
    dispose();
    assert.equal(listener, undefined);
    foregroundDeadline(app, delay, () => failures++)();
    t.mock.timers.tick(delay);
    assert.equal(failures, 1);
  });
}

test('a background termination requests one replacement on return', () => {
  let attempts = 0;
  const recovery = createMobileWebViewLivenessRecovery({
    inject: assert.fail,
    recover: () => attempts++,
    exhausted: assert.fail,
  });
  recovery.processTerminated(false);
  recovery.processTerminated(false);
  assert.equal(attempts, 0);
  recovery.foreground(false);
  recovery.foreground(false);
  assert.equal(attempts, 1);
  recovery.dispose();
});
