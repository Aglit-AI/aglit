import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';

import {
  createMobileWebViewLivenessRecovery,
  MOBILE_WEBVIEW_LIVENESS_TIMEOUT_MS,
} from './mobileWebViewLivenessRecovery.ts';

function harness() {
  let recovered = 0;
  let exhausted = 0;
  let script = '';
  let callback: (() => void) | null = null;
  const recovery = createMobileWebViewLivenessRecovery({
    inject: value => {
      script = value;
    },
    recover: () => {
      recovered++;
    },
    exhausted: () => {
      exhausted++;
    },
    schedule: (value, delay) => {
      assert.equal(delay, MOBILE_WEBVIEW_LIVENESS_TIMEOUT_MS);
      callback = value;
      return 1 as unknown as ReturnType<typeof setTimeout>;
    },
    cancel: () => {
      callback = null;
    },
  });
  return {
    recovery,
    counts: () => ({ recovered, exhausted }),
    timeout: () => callback?.(),
    pendingCallback: () => callback,
    documentReply: (hasContent = true, readyState = 'complete') => {
      let reply: { token: string } | null = null;
      vm.runInNewContext(script, {
        document: { readyState, getElementById: () => ({ childElementCount: hasContent ? 1 : 0 }) },
        window: {
          ReactNativeWebView: {
            postMessage: (value: string) => {
              reply = JSON.parse(value);
            },
          },
        },
      });
      return reply as { token: string } | null;
    },
  };
}

test('foreground keeps a live document and its route without remounting', () => {
  const h = harness();
  h.recovery.foreground(true);
  assert.equal(h.recovery.acknowledge(h.documentReply()?.token), true);
  h.timeout();
  assert.deepEqual(h.counts(), { recovered: 0, exhausted: 0 });
});

test('blank or loading documents do not acknowledge liveness and recover once', () => {
  for (const [hasContent, readyState] of [
    [false, 'complete'],
    [true, 'loading'],
  ] as const) {
    const h = harness();
    h.recovery.foreground(true);
    assert.equal(h.documentReply(hasContent, readyState), null);
    h.timeout();
    h.timeout();
    assert.deepEqual(h.counts(), { recovered: 1, exhausted: 0 });
  }
});

test('duplicate process death events coalesce and a failed replacement stops automatic reloads', () => {
  const h = harness();
  h.recovery.processTerminated(true);
  h.recovery.processTerminated(true);
  assert.deepEqual(h.counts(), { recovered: 1, exhausted: 0 });
  h.recovery.documentChanged();
  h.recovery.processTerminated(true);
  assert.deepEqual(h.counts(), { recovered: 1, exhausted: 1 });
});

test('background termination defers remount until foreground, even when not ready', () => {
  const h = harness();
  h.recovery.processTerminated(false);
  h.recovery.processTerminated(false);
  assert.equal(h.counts().recovered, 0);
  h.recovery.foreground(false);
  assert.equal(h.counts().recovered, 1);
});

test('a second unresponsive foreground stops automatic recovery after replacement', () => {
  const h = harness();
  h.recovery.foreground(true);
  h.timeout();
  h.recovery.documentChanged();
  h.recovery.foreground(true);
  h.timeout();
  assert.deepEqual(h.counts(), { recovered: 1, exhausted: 1 });
});

test('scope changes discard deferred termination from the old document', () => {
  const h = harness();
  h.recovery.processTerminated(false);
  h.recovery.documentChanged();
  h.recovery.foreground(false);
  assert.deepEqual(h.counts(), { recovered: 0, exhausted: 0 });
});

test('background cancellation and changed scope ignore stale replies and callbacks', () => {
  for (const cancel of ['cancelProbe', 'documentChanged', 'dispose'] as const) {
    const h = harness();
    h.recovery.foreground(true);
    const reply = h.documentReply();
    const stale = h.pendingCallback();
    h.recovery[cancel]();
    assert.equal(h.recovery.acknowledge(reply?.token), false);
    stale?.();
    assert.equal(h.counts().recovered, 0);
  }
});

test('stale acknowledgement cannot cancel a later foreground probe', () => {
  const h = harness();
  h.recovery.foreground(true);
  const old = h.documentReply();
  h.recovery.cancelProbe();
  h.recovery.foreground(true);
  assert.equal(h.recovery.acknowledge(old?.token), false);
  h.timeout();
  assert.equal(h.counts().recovered, 1);
});

test('only a healthy later foreground rearms recovery after a replacement', () => {
  const h = harness();
  h.recovery.processTerminated(true);
  h.recovery.documentChanged();
  h.recovery.foreground(true);
  h.recovery.acknowledge(h.documentReply()?.token);
  h.recovery.processTerminated(true);
  assert.deepEqual(h.counts(), { recovered: 2, exhausted: 0 });
});

test('unready documents are not probed and disposed controllers cannot recover', () => {
  const h = harness();
  h.recovery.foreground(false);
  assert.equal(h.pendingCallback(), null);
  h.recovery.dispose();
  h.recovery.processTerminated(true);
  h.recovery.foreground(true);
  assert.equal(h.counts().recovered, 0);
});

test('injection failure recovers without leaving a pending timeout', () => {
  let recovered = 0;
  const recovery = createMobileWebViewLivenessRecovery({
    inject: () => {
      throw new Error('native process gone');
    },
    recover: () => {
      recovered++;
    },
    exhausted: () => assert.fail('first failure should recover'),
  });
  recovery.foreground(true);
  assert.equal(recovered, 1);
  recovery.dispose();
});

test('a failed unready document retries on a real later foreground after an offline replacement', () => {
  const h = harness();
  h.recovery.foreground(false, true);
  h.recovery.documentChanged();
  h.recovery.foreground(false, true);
  assert.deepEqual(h.counts(), { recovered: 2, exhausted: 0 });
});

test('a live document cancels stale recovery and permits a new independent termination', () => {
  const h = harness();
  h.recovery.foreground(true);
  const stale = h.pendingCallback();
  h.recovery.documentAlive();
  stale?.();
  assert.equal(h.counts().recovered, 0);
  h.recovery.processTerminated(true);
  h.recovery.documentAlive();
  h.recovery.processTerminated(true);
  assert.deepEqual(h.counts(), { recovered: 2, exhausted: 0 });
});
