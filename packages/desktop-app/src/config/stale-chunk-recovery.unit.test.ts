/** @jest-environment jsdom */

import { installStaleChunkRecovery } from './stale-chunk-recovery';

it('reloads once for stale Vite chunks and prevents a reload loop', () => {
  const reload = jest.fn();
  const target = new EventTarget() as Window;
  Object.assign(target, {
    sessionStorage: window.sessionStorage,
    location: { reload },
  });
  window.sessionStorage.clear();
  const uninstall = installStaleChunkRecovery(target);
  const first = new Event('vite:preloadError', { cancelable: true });
  target.dispatchEvent(first);
  target.dispatchEvent(new Event('vite:preloadError', { cancelable: true }));
  expect(first.defaultPrevented).toBe(true);
  expect(reload).toHaveBeenCalledTimes(1);
  uninstall();
});
