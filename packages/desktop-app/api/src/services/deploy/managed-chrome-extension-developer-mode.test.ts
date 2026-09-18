import assert from 'node:assert/strict';
import test from 'node:test';
import { enableManagedExtensionDeveloperMode } from './managed-chrome-extension-developer-mode';

test('restores Developer mode once and leaves an already enabled toggle on', () => {
  let enabled = false;
  let clicks = 0;
  const toggle = {
    getAttribute: (name: string) => (name === 'aria-pressed' ? String(enabled) : null),
    hasAttribute: (name: string) => name === 'checked' && enabled,
    click: () => {
      enabled = !enabled;
      clicks++;
    },
  };
  // No checked JavaScript property: this matches the observed Chrome script world.
  enableManagedExtensionDeveloperMode(toggle);
  enableManagedExtensionDeveloperMode(toggle);
  assert.equal(enabled, true);
  assert.equal(clicks, 1);
});

test('accepts the checked DOM attribute without toggling or requiring a custom element property', () => {
  enableManagedExtensionDeveloperMode({
    getAttribute: () => null,
    hasAttribute: name => name === 'checked',
    click: () => assert.fail('An enabled toggle must never be clicked'),
  });
});

test('fails clearly when policy prevents Developer mode or its control is missing', () => {
  assert.throws(() => enableManagedExtensionDeveloperMode(null), /unavailable/);
  assert.throws(
    () =>
      enableManagedExtensionDeveloperMode({
        getAttribute: name => (name === 'aria-disabled' ? 'true' : 'false'),
        hasAttribute: () => false,
        click: () => assert.fail('A policy-disabled control must not be clicked'),
      }),
    /policy prevents/
  );
});
