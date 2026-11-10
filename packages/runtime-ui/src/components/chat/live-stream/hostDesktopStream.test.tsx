import type { LiveStream } from '@aglit-ai/types';
import { isHostDesktopStream } from './hostDesktopStream';

const desktop = { streamId: 'display-1', appId: 'desktop', type: 'desktop', status: 'running' } as LiveStream;
const phone = { ...desktop, streamId: 'device:phone-one', registeredDeviceId: 'phone-one', desktopPlatform: 'ios' } as LiveStream;

test('new phone frames cannot replace the host desktop, regardless of stream order', () => {
  for (const streams of [[phone, desktop], [desktop, { ...phone, updatedAt: Date.now() }]]) {
    expect(streams.find(isHostDesktopStream)).toBe(desktop);
    expect(streams).toHaveLength(2);
  }
});

test('an unavailable host never falls back to a registered peripheral', () => {
  expect([phone].find(isHostDesktopStream)).toBeUndefined();
  expect(isHostDesktopStream(null)).toBe(false);
  expect(isHostDesktopStream({ ...phone, desktopPlatform: 'android' })).toBe(false);
});
