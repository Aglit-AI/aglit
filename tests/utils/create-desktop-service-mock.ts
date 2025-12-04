import { jest } from '@jest/globals';
import type { DesktopService } from '../../packages/desktop-app/api/src/services/core/desktop-automation-service';
import type { DesktopWindow, DisplayInfo } from '../../packages/desktop-app/api/src/services/tool/first-party-providers/desktop/types';

type AsyncFn<T = unknown> = (...args: any[]) => Promise<T>;

export type DesktopServiceMock = DesktopService & {
  isAvailable: jest.MockedFunction<AsyncFn<boolean>>;
  getAutomationMethod: jest.MockedFunction<() => string>;
  getDisplays: jest.MockedFunction<AsyncFn<DisplayInfo[]>>;
  getWindows: jest.MockedFunction<AsyncFn<DesktopWindow[]>>;
  getWindowById: jest.MockedFunction<AsyncFn<DesktopWindow | null>>;
  captureDesktopScreenshot: jest.MockedFunction<AsyncFn<null>>;
  captureDisplayScreenshot: jest.MockedFunction<AsyncFn<null>>;
  captureWindowScreenshot: jest.MockedFunction<AsyncFn<null>>;
};

export const createDesktopServiceMock = (): DesktopServiceMock => {
  const mock: Record<string, any> = {
    isAvailable: jest.fn(async () => true),
    getAutomationMethod: jest.fn(() => 'mock-desktop'),
    getDisplays: jest.fn(async () => [] as DisplayInfo[]),
    getWindows: jest.fn(async () => [] as DesktopWindow[]),
    getWindowById: jest.fn(async () => null),
    focusWindow: jest.fn(async () => true),
    setWindowBounds: jest.fn(async () => true),
    click: jest.fn(async () => true),
    type: jest.fn(async () => true),
    scroll: jest.fn(async () => true),
    touchpadExpand: jest.fn(async () => true),
    drag: jest.fn(async () => true),
    checkMacOS: jest.fn(() => undefined),
    captureDesktopScreenshot: jest.fn(async () => null),
    captureDisplayScreenshot: jest.fn(async () => null),
    captureWindowScreenshot: jest.fn(async () => null),
    retrieveLatestSessionRecording: jest.fn(async () => null),
    recordSessionRecording: jest.fn(async () => undefined),
    stopSessionRecording: jest.fn(async () => undefined),
    getAccessibilityTree: jest.fn(async () => ({
      success: true,
      tree: null,
      warnings: [],
    })),
  };

  return mock as DesktopServiceMock;
};
