import 'reflect-metadata';

import type { EnumeratedWindow } from './window-management-interface';
import {
  filterUserFacingMacWindows,
  isInternalDesktopHostWindow,
} from './mac-window-management-service';

const makeWindow = (overrides: Partial<EnumeratedWindow> = {}): EnumeratedWindow => ({
  id: '100',
  title: 'Aglit',
  appName: 'Aglit AI (Dev)',
  appId: 'ai.aglit-dev.desktop',
  ownerName: 'Aglit AI (Dev)',
  isOnScreen: true,
  isFrontmost: false,
  bounds: { x: 100, y: 100, width: 900, height: 700 },
  ...overrides,
});

describe('macOS user-facing window filtering', () => {
  it('excludes the hidden remote desktop host while preserving same-bundle app windows', () => {
    const visibleWindow = makeWindow({ id: '101', title: 'Aglit' });
    const internalHostWindow = makeWindow({
      id: '102',
      title: 'Aglit Remote Desktop Host',
      isOnScreen: false,
      bounds: { x: 0, y: 0, width: 320, height: 240 },
    });

    expect(filterUserFacingMacWindows([internalHostWindow, visibleWindow])).toEqual([
      visibleWindow,
    ]);
  });

  it('matches the internal host title exactly after case and whitespace normalization', () => {
    expect(
      isInternalDesktopHostWindow(makeWindow({ title: '  AGLIT REMOTE DESKTOP HOST  ' }))
    ).toBe(true);
    expect(isInternalDesktopHostWindow(makeWindow({ title: 'Remote Desktop' }))).toBe(false);
  });
});
