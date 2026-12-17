'use strict';
// node --test scripts/deploy/package-build-receipt.test.cjs
// Which pending Desktop candidates release their output selection at once.
const test = require('node:test');
const assert = require('node:assert');
const { unpublishableCandidates } = require('./package-build-receipt.cjs');

const staging = { environment: 'staging' };
const current = 'c'.repeat(40);
const candidate = (source, version, orphaned = false) => ({ built: { source: source.repeat(40), version }, orphaned });
const names = list => list.map(c => c.built.version + (c.orphaned ? '-orphan' : ''));

test('Staging candidates older than the newest published Staging package retire at once', () => {
  const list = [candidate('a', '5.0.26440'), candidate('b', '5.0.26447'), candidate('d', '5.0.26450')];
  assert.deepStrictEqual(names(unpublishableCandidates(list, staging, '5.0.26447', current)), ['5.0.26440']);
});

test('numeric version order, not text order', () => {
  const list = [candidate('a', '5.0.9999'), candidate('b', '5.0.10001')];
  assert.deepStrictEqual(names(unpublishableCandidates(list, staging, '5.0.10000', current)), ['5.0.9999']);
});

test('Production candidates keep the slot rule even when older than a published package', () => {
  const list = [candidate('a', '5.0.26440'), candidate('b', '5.0.26441')];
  assert.deepStrictEqual(unpublishableCandidates(list, undefined, '5.0.26447', current), []);
});

test('nothing published yet retires nothing', () => {
  assert.deepStrictEqual(unpublishableCandidates([candidate('a', '5.0.1')], staging, undefined, current), []);
});

test('a selector whose package directory is gone retires in any scope', () => {
  const list = [candidate('a', '5.0.26400', true), candidate('b', '5.0.26401')];
  assert.deepStrictEqual(names(unpublishableCandidates(list, undefined, undefined, current)), ['5.0.26400-orphan']);
  assert.deepStrictEqual(names(unpublishableCandidates(list, staging, undefined, current)), ['5.0.26400-orphan']);
});

test("this build's own source and an unknown source head are never retired", () => {
  const own = { built: { source: current, version: '5.0.1' }, orphaned: true };
  assert.deepStrictEqual(unpublishableCandidates([own], staging, '5.0.9', current), []);
  assert.deepStrictEqual(unpublishableCandidates([candidate('a', '5.0.1', true)], staging, '5.0.9', undefined), []);
});
