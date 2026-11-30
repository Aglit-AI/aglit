import assert from 'node:assert/strict';
import { test } from 'node:test';
// node --test strips types at runtime and needs the real .ts path; the app tsconfig does not enable allowImportingTsExtensions.
// @ts-ignore TS5097
import { chatDraftStorageKey, decodeSessionDraft, encodeSessionDraft, writeSessionDraft } from './sessionDraftStorage.ts';

test('clearing a sent draft leaves nothing to restore after a reload', () => {
  const entries = new Map<string, string>();
  const storage = { setItem: entries.set.bind(entries), removeItem: entries.delete.bind(entries) };
  const key = chatDraftStorageKey('first', 'employee', 'device');
  const other = chatDraftStorageKey('second', 'employee', 'device');
  writeSessionDraft(storage, key, encodeSessionDraft('sent text'));
  writeSessionDraft(storage, other, encodeSessionDraft('unsent text'));
  assert.equal(decodeSessionDraft(entries.get(key) ?? null), 'sent text');

  writeSessionDraft(storage, key, encodeSessionDraft(''));

  assert.equal(decodeSessionDraft(entries.get(key) ?? null), null);
  assert.equal(decodeSessionDraft(entries.get(other) ?? null), 'unsent text');
});

test('drafts expire and legacy text is not restored', () => {
  const stored = encodeSessionDraft('old text', 0);
  assert.equal(decodeSessionDraft(stored, 24 * 60 * 60 * 1000 - 1), 'old text');
  assert.equal(decodeSessionDraft(stored, 24 * 60 * 60 * 1000), null);
  assert.equal(decodeSessionDraft('legacy plain text'), null);
});
