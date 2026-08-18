'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { LocalViteImporterTracker } = require('./local-vite-importer-tracker');

test('matches a Vite importer when its cache-busting query is omitted from the referrer', () => {
  const tracker = new LocalViteImporterTracker();

  tracker.remember('/src/main.tsx?aglitRemoteDevBust=123');

  assert.equal(tracker.has('http://app.localhost:8788/src/main.tsx'), true);
});

test('keeps different module paths isolated', () => {
  const tracker = new LocalViteImporterTracker();

  tracker.remember('/src/main.tsx?aglitRemoteDevBust=123');

  assert.equal(tracker.has('/src/App.tsx'), false);
});

test('expires old importer entries', () => {
  let now = 1_000;
  const tracker = new LocalViteImporterTracker({ ttlMs: 50, now: () => now });
  tracker.remember('/src/main.tsx');

  now = 1_051;

  assert.equal(tracker.has('/src/main.tsx'), false);
});
