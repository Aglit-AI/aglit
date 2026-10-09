import assert from 'node:assert/strict';
import test from 'node:test';
import {
  managedChromeExtensionReadinessError,
  waitForManagedChromeExtensionReadiness,
} from './managed-chrome-extension-readiness';

const expected = { extensionId: 'managed-extension', version: '1.2.49' };
test('managed extension readiness requires exact live native identity and version', () => {
  assert.match(
    managedChromeExtensionReadinessError(
      {
        connected: true,
        extensionId: expected.extensionId,
        installedVersion: expected.version,
        bundleVersion: expected.version,
      },
      expected
    )!,
    /identity/
  );
  assert.match(
    managedChromeExtensionReadinessError(
      {
        connected: true,
        liveExtensionId: 'web-store-extension',
        extensionVersion: expected.version,
      },
      expected
    )!,
    /identity/
  );
  assert.match(
    managedChromeExtensionReadinessError(
      { connected: true, liveExtensionId: expected.extensionId, extensionVersion: '1.2.34' },
      expected
    )!,
    /version/
  );
  assert.match(
    managedChromeExtensionReadinessError(
      {
        connected: false,
        liveExtensionId: expected.extensionId,
        extensionVersion: expected.version,
      },
      expected
    )!,
    /not connected/
  );
  assert.equal(
    managedChromeExtensionReadinessError(
      {
        connected: true,
        liveExtensionId: expected.extensionId,
        extensionVersion: expected.version,
      },
      expected
    ),
    null
  );
});

test('managed extension readiness waits for live adoption and fails on a bounded stale version', async () => {
  let clock = 0;
  let reads = 0;
  const timing = {
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
    pollMs: 2,
    timeoutMs: 5,
  };
  await waitForManagedChromeExtensionReadiness({
    ...timing,
    expected,
    readStatus: async () => ({
      connected: true,
      liveExtensionId: expected.extensionId,
      extensionVersion: ++reads === 2 ? expected.version : '1.2.34',
    }),
  });
  assert.equal(reads, 2);
  assert.equal(clock, 2);
  await assert.rejects(
    waitForManagedChromeExtensionReadiness({
      ...timing,
      expected,
      readStatus: async () => ({
        connected: true,
        liveExtensionId: expected.extensionId,
        extensionVersion: '1.2.34',
      }),
    }),
    /readiness failed.*version/
  );
  assert.equal(clock, 7);
});

test('managed extension readiness propagates authenticated endpoint errors without retrying elsewhere', async () => {
  await assert.rejects(
    waitForManagedChromeExtensionReadiness({
      expected,
      timeoutMs: 5,
      readStatus: async () => {
        throw new Error('HTTP 401');
      },
    }),
    /HTTP 401/
  );
});

test('managed extension readiness retries a timed-out read within its existing budget', async () => {
  let clock = 0;
  let reads = 0;
  await waitForManagedChromeExtensionReadiness({
    expected,
    timeoutMs: 10,
    pollMs: 2,
    now: () => clock,
    sleep: async ms => {
      clock += ms;
    },
    readStatus: async () => {
      if (++reads === 1) {
        clock += 3;
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      }
      return {
        connected: true,
        liveExtensionId: expected.extensionId,
        extensionVersion: expected.version,
      };
    },
  });
  assert.equal(reads, 2);
  assert.equal(clock, 5);
});

test('repeated status timeouts fail closed at the readiness deadline', async () => {
  let clock = 0;
  let reads = 0;
  await assert.rejects(
    waitForManagedChromeExtensionReadiness({
      expected,
      timeoutMs: 10,
      pollMs: 2,
      now: () => clock,
      sleep: async ms => {
        clock += ms;
      },
      readStatus: async () => {
        reads++;
        clock += 3;
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      },
    }),
    /Managed Chrome extension readiness failed.*timed out/
  );
  assert.equal(reads, 2);
  assert.equal(clock, 10);
});
