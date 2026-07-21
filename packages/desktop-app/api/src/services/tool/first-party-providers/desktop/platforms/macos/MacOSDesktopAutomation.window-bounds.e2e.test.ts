/// <reference types="jest" />

import 'reflect-metadata';

import { execFileSync } from 'node:child_process';

import { MacOSDesktopAutomation } from './MacOSDesktopAutomation';

const describeWindowBoundsE2E =
  process.platform === 'darwin' && process.env.RUN_DESKTOP_WINDOW_BOUNDS_E2E === '1'
    ? describe
    : describe.skip;

const getFrontmostApp = (): string =>
  execFileSync(
    'osascript',
    [
      '-e',
      'tell application "System Events" to get name of first application process whose frontmost is true',
    ],
    { encoding: 'utf8' }
  ).trim();

describeWindowBoundsE2E('MacOSDesktopAutomation background window bounds', () => {
  jest.setTimeout(20_000);

  it('resizes background Chrome without changing the frontmost app', async () => {
    const automation = new MacOSDesktopAutomation();
    const windows = await automation.getWindows('com.google.Chrome');
    const target = windows.find(window => window.title.includes('Aglit Workspace')) ?? windows[0];
    expect(target).toBeDefined();
    if (!target) {
      return;
    }

    const originalBounds = target.bounds;
    const testBounds = {
      ...originalBounds,
      width: originalBounds.width === 600 ? 601 : 600,
      height: Math.max(700, Math.min(originalBounds.height, 800)),
    };
    const frontmostBefore = getFrontmostApp();

    try {
      await expect(
        automation.setWindowBounds(target.id, target.appId, testBounds, target)
      ).resolves.toBe(true);
      expect(getFrontmostApp()).toBe(frontmostBefore);

      const resized = (await automation.getWindows(target.appId)).find(
        window => window.id === target.id
      );
      expect(resized?.bounds.width).toBe(testBounds.width);
      expect(resized?.bounds.height).toBe(testBounds.height);
    } finally {
      const current =
        (await automation.getWindows(target.appId)).find(window => window.id === target.id) ??
        target;
      await automation.setWindowBounds(target.id, target.appId, originalBounds, current);
    }

    expect(getFrontmostApp()).toBe(frontmostBefore);
  });
});
