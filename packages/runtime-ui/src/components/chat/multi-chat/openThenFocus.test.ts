import assert from 'node:assert/strict';
import test from 'node:test';
import { openThenFocus } from './openThenFocus';

test('a thumbnail tap opens the device view before the remote focus answers', async () => {
  const events: string[] = [];
  let resolveFocus: (value: boolean) => void = () => undefined;
  const pending = openThenFocus({
    focus: () => new Promise<boolean>((resolve) => { resolveFocus = resolve; }),
    onOpen: () => events.push('opened'),
    onFocusError: () => events.push('error'),
  });
  assert.deepEqual(events, ['opened']);
  resolveFocus(true);
  assert.equal(await pending, true);
  assert.deepEqual(events, ['opened']);
});

test('a failed, rejected or throwing remote focus is still reported after opening', async () => {
  const failures: Array<() => Promise<boolean>> = [
    async () => false,
    async () => { throw new Error('timeout'); },
    () => { throw new Error('sync'); },
  ];
  for (const focus of failures) {
    const events: string[] = [];
    const focused = await openThenFocus({
      focus,
      onOpen: () => events.push('opened'),
      onFocusError: (message) => events.push(`error:${message}`),
    });
    assert.equal(focused, false);
    assert.equal(events[0], 'opened');
    assert.equal(events.length, 2);
    assert.match(events[1], /^error:Unable to bring this target/);
  }
});
