import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopEncodingLimit, isLocalDesktop } from './desktopVideoDemand';

test('only the same known computer is a self-view', () => {
  assert.equal(isLocalDesktop('local', 'local'), true);
  assert.equal(isLocalDesktop('local', 'other'), false);
  assert.equal(isLocalDesktop(undefined, undefined), false);
  assert.equal(isLocalDesktop('', ''), false);
});

test('chat activity caps both axes without relaxing a stricter sender limit', () => {
  for (const [width, height] of [[1920, 1080], [3840, 2160], [1440, 2560], [5120, 1440], [640, 480]]) {
    const limit = desktopEncodingLimit(width, height, true, 30, 1);
    assert.equal(limit.maxFramerate, 15);
    assert.ok(limit.scaleResolutionDownBy >= 1);
    assert.ok(width / limit.scaleResolutionDownBy <= 1280);
    assert.ok(height / limit.scaleResolutionDownBy <= 720);
  }
  assert.deepEqual(desktopEncodingLimit(1280, 720, true, 10, 2), {
    maxFramerate: 10, scaleResolutionDownBy: 2,
  });
});

test('ending activity returns to the current transport profile', () => {
  assert.deepEqual(desktopEncodingLimit(3840, 2160, false, 24, 1.5), {
    maxFramerate: 24, scaleResolutionDownBy: 1.5,
  });
});
