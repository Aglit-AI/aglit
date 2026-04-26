import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { container } from 'tsyringe';

import { BrowserService } from '../browser/browser-automation-service.js';
import { DesktopService } from '../desktop-automation-service.js';

const execFileAsync = promisify(execFile);

export type WebRtcInputTarget = {
  streamType: 'desktop' | 'app' | 'browser';
  appId?: string;
  windowId?: string;
  tabId?: number;
  displayId?: number;
};

export type WebRtcInputMessage =
  | {
      type: 'focus';
      target: WebRtcInputTarget;
    }
  | {
      type: 'move';
      target: WebRtcInputTarget;
      x: number;
      y: number;
    }
  | {
      type: 'click';
      target: WebRtcInputTarget;
      x: number;
      y: number;
      clickType?: 'left' | 'right' | 'double';
    }
  | {
      type: 'drag';
      target: WebRtcInputTarget;
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
    }
  | {
      type: 'scroll';
      target: WebRtcInputTarget;
      deltaX?: number;
      deltaY?: number;
      x?: number;
      y?: number;
    }
  | {
      type: 'type';
      target: WebRtcInputTarget;
      text: string;
    }
  | {
      type: 'key';
      target: WebRtcInputTarget;
      key: string;
      modifiers?: {
        shift?: boolean;
        control?: boolean;
        option?: boolean;
        command?: boolean;
      };
    };

const getDesktopService = () => container.resolve(DesktopService);
const getBrowserService = () => container.resolve(BrowserService);
let lastDesktopWebRtcPermissionRequestAt = 0;

const getBundledRuntimeNodePath = (): string | null => {
  if (process.platform !== 'darwin') {
    return null;
  }
  const candidateRoots = new Set<string>();
  if (typeof process.resourcesPath === 'string' && process.resourcesPath.trim().length > 0) {
    candidateRoots.add(process.resourcesPath.trim());
  }
  if (typeof process.execPath === 'string' && process.execPath.trim().length > 0) {
    candidateRoots.add(path.resolve(process.execPath.trim(), '..', '..', 'Resources'));
  }
  for (const root of candidateRoots) {
    const candidate = path.join(root, 'app.asar.unpacked', 'dist-electron', 'runtime', 'node');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
};

const runDesktopJxa = async (script: string, timeoutMs: number): Promise<void> => {
  const scriptPath = path.join(
    os.tmpdir(),
    `aglit-webrtc-desktop-${Date.now()}-${Math.random()}.jxa`
  );
  try {
    fs.writeFileSync(scriptPath, script, 'utf8');
    const bundledRuntimeNodePath = getBundledRuntimeNodePath();
    if (bundledRuntimeNodePath) {
      await execFileAsync(
        bundledRuntimeNodePath,
        [
          '-e',
          [
            "const { execFileSync } = require('child_process');",
            "execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', process.argv[1]], { stdio: 'inherit' });",
          ].join(' '),
          scriptPath,
        ],
        {
          timeout: timeoutMs,
        }
      );
      return;
    }
    await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', scriptPath], {
      timeout: timeoutMs,
    });
  } finally {
    try {
      fs.unlinkSync(scriptPath);
    } catch {
      // ignore cleanup failures
    }
  }
};

const dispatchDesktopMoveViaJxa = async (x: number, y: number): Promise<void> => {
  await runDesktopJxa(
    `
ObjC.import('CoreGraphics');
const point = $.CGPointMake(${x}, ${y});
const eventSource = $.CGEventSourceCreate($.kCGEventSourceStateCombinedSessionState);
if (!eventSource) {
  throw new Error('Unable to create mouse event source');
}
$.CGWarpMouseCursorPosition(point);
$.CGAssociateMouseAndMouseCursorPosition(true);
const moveEvent = $.CGEventCreateMouseEvent(
  eventSource,
  $.kCGEventMouseMoved,
  point,
  $.kCGMouseButtonLeft
);
if (!moveEvent) {
  throw new Error('Failed to create mouse move event');
}
$.CGEventPost($.kCGHIDEventTap, moveEvent);
`,
    3000
  );
};

const dispatchDesktopClickViaJxa = async (
  x: number,
  y: number,
  clickType: 'left' | 'right' | 'double'
): Promise<void> => {
  const isRight = clickType === 'right';
  const clickCount = clickType === 'double' ? 2 : 1;
  await runDesktopJxa(
    `
ObjC.import('CoreGraphics');
ObjC.import('Foundation');
const point = $.CGPointMake(${x}, ${y});
const eventSource = $.CGEventSourceCreate($.kCGEventSourceStateCombinedSessionState);
if (!eventSource) {
  throw new Error('Unable to create mouse event source');
}
function sleepSeconds(sec) {
  if (!sec || sec <= 0) return;
  $.NSThread.sleepForTimeInterval(sec);
}
$.CGWarpMouseCursorPosition(point);
sleepSeconds(0.03);
const moveEvent = $.CGEventCreateMouseEvent(
  eventSource,
  $.kCGEventMouseMoved,
  point,
  ${isRight ? '$.kCGMouseButtonRight' : '$.kCGMouseButtonLeft'}
);
if (moveEvent) {
  $.CGEventPost($.kCGHIDEventTap, moveEvent);
}
const mouseButton = ${isRight ? '$.kCGMouseButtonRight' : '$.kCGMouseButtonLeft'};
const downType = ${isRight ? '$.kCGEventRightMouseDown' : '$.kCGEventLeftMouseDown'};
const upType = ${isRight ? '$.kCGEventRightMouseUp' : '$.kCGEventLeftMouseUp'};
for (let i = 0; i < ${clickCount}; i++) {
  const clickState = i + 1;
  const mouseDown = $.CGEventCreateMouseEvent(eventSource, downType, point, mouseButton);
  const mouseUp = $.CGEventCreateMouseEvent(eventSource, upType, point, mouseButton);
  if (!mouseDown || !mouseUp) {
    throw new Error('Failed to create mouse click event');
  }
  $.CGEventSetIntegerValueField(mouseDown, $.kCGMouseEventClickState, clickState);
  $.CGEventSetIntegerValueField(mouseUp, $.kCGMouseEventClickState, clickState);
  $.CGEventPost($.kCGHIDEventTap, mouseDown);
  sleepSeconds(0.03);
  $.CGEventPost($.kCGHIDEventTap, mouseUp);
  if (i < ${clickCount} - 1) {
    sleepSeconds(0.05);
  }
}
`,
    5000
  );
};

const dispatchDesktopDragViaJxa = async (
  fromX: number,
  fromY: number,
  toX: number,
  toY: number
): Promise<void> => {
  await runDesktopJxa(
    `
ObjC.import('CoreGraphics');
ObjC.import('Foundation');
const startPoint = $.CGPointMake(${fromX}, ${fromY});
const endPoint = $.CGPointMake(${toX}, ${toY});
const eventSource = $.CGEventSourceCreate($.kCGEventSourceStateCombinedSessionState);
if (!eventSource) {
  throw new Error('Unable to create mouse event source');
}
function sleepSeconds(sec) {
  if (!sec || sec <= 0) return;
  $.NSThread.sleepForTimeInterval(sec);
}
$.CGWarpMouseCursorPosition(startPoint);
sleepSeconds(0.03);
const downEvent = $.CGEventCreateMouseEvent(eventSource, $.kCGEventLeftMouseDown, startPoint, $.kCGMouseButtonLeft);
if (!downEvent) {
  throw new Error('Failed to create mouse down event');
}
$.CGEventPost($.kCGHIDEventTap, downEvent);
sleepSeconds(0.03);
const dragEvent = $.CGEventCreateMouseEvent(eventSource, $.kCGEventLeftMouseDragged, endPoint, $.kCGMouseButtonLeft);
if (!dragEvent) {
  throw new Error('Failed to create drag event');
}
$.CGEventPost($.kCGHIDEventTap, dragEvent);
sleepSeconds(0.03);
const upEvent = $.CGEventCreateMouseEvent(eventSource, $.kCGEventLeftMouseUp, endPoint, $.kCGMouseButtonLeft);
if (!upEvent) {
  throw new Error('Failed to create mouse up event');
}
$.CGEventPost($.kCGHIDEventTap, upEvent);
`,
    5000
  );
};

const ensureDesktopWebRtcAutomationReady = async (): Promise<void> => {
  if (process.platform !== 'darwin') {
    return;
  }
  const desktopService = getDesktopService();
  const availability = await desktopService.getAvailabilityStatus();
  if (availability.available) {
    return;
  }
  if (availability.reason === 'permission_denied' || availability.reason === 'permission_unknown') {
    const now = Date.now();
    if (now - lastDesktopWebRtcPermissionRequestAt >= 10_000) {
      lastDesktopWebRtcPermissionRequestAt = now;
      await desktopService.requestAndWaitForPermissions({
        timeoutMs: 1500,
        pollIntervalMs: 500,
      });
    }
    const refreshedAvailability = await desktopService.getAvailabilityStatus();
    if (refreshedAvailability.available) {
      return;
    }
    throw new Error(
      refreshedAvailability.message || 'Desktop automation requires macOS Accessibility permission.'
    );
  }
  throw new Error(availability.message || 'Desktop automation is not available.');
};

const toNumericWindowId = (value: string | undefined): number | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().replace(/^window:/, '');
  const parsed = Number.parseInt(normalized, 10);
  return Number.isFinite(parsed) ? parsed : null;
};

const resolveDesktopInputTarget = async (target: WebRtcInputTarget) => {
  if (target.streamType === 'desktop') {
    const displays = await getDesktopService().getDisplays();
    const requestedDisplayId =
      typeof target.displayId === 'number' && Number.isFinite(target.displayId)
        ? Math.trunc(target.displayId)
        : null;
    const matchedDisplay =
      requestedDisplayId !== null
        ? (displays.find(display => Number.parseInt(display.id, 10) === requestedDisplayId) ?? null)
        : null;
    return {
      appId: 'desktop',
      windowId: null,
      bounds: null,
      ownerName: 'Desktop',
      displayBounds: matchedDisplay?.bounds ?? null,
    };
  }
  const appId =
    typeof target.appId === 'string' && target.appId.trim().length > 0 ? target.appId.trim() : null;
  const numericWindowId = toNumericWindowId(target.windowId);
  if (!appId || numericWindowId === null) {
    throw new Error('App WebRTC input requires appId and numeric windowId');
  }
  const window = await getDesktopService().getWindowById(numericWindowId, appId);
  if (!window?.bounds) {
    throw new Error(`Window ${numericWindowId} for ${appId} is no longer available`);
  }
  return {
    appId,
    windowId: numericWindowId,
    bounds: window.bounds,
    ownerName: window.ownerName || appId,
    displayBounds: null,
  };
};

const toScreenPoint = async (
  target: WebRtcInputTarget,
  point: { x: number; y: number }
): Promise<{ x: number; y: number }> => {
  if (target.streamType === 'desktop') {
    const resolved = await resolveDesktopInputTarget(target);
    if (resolved.displayBounds) {
      return {
        x: Math.round(resolved.displayBounds.x + point.x),
        y: Math.round(resolved.displayBounds.y + point.y),
      };
    }
    return { x: Math.round(point.x), y: Math.round(point.y) };
  }
  const resolved = await resolveDesktopInputTarget(target);
  if (!resolved.bounds) {
    throw new Error('Window bounds unavailable for WebRTC input');
  }
  return {
    x: Math.round(resolved.bounds.x + point.x),
    y: Math.round(resolved.bounds.y + point.y),
  };
};

const mapBrowserKey = (rawKey: string): string => {
  const normalized = rawKey.trim().toLowerCase();
  const map: Record<string, string> = {
    esc: 'Escape',
    escape: 'Escape',
    enter: 'Enter',
    return: 'Enter',
    tab: 'Tab',
    backspace: 'Backspace',
    delete: 'Delete',
    home: 'Home',
    end: 'End',
    pageup: 'PageUp',
    pagedown: 'PageDown',
    up: 'ArrowUp',
    down: 'ArrowDown',
    left: 'ArrowLeft',
    right: 'ArrowRight',
    arrowup: 'ArrowUp',
    arrowdown: 'ArrowDown',
    arrowleft: 'ArrowLeft',
    arrowright: 'ArrowRight',
    space: ' ',
  };
  if (map[normalized]) {
    return map[normalized];
  }
  return /^f\d{1,2}$/i.test(rawKey) ? rawKey.toUpperCase() : rawKey;
};

export const dispatchWebRtcInput = async (
  agentId: string | null | undefined,
  sessionId: string,
  message: WebRtcInputMessage
): Promise<void> => {
  if (message.type !== 'focus' && (await tryDispatchDirectDesktopWebRtcInput(sessionId, message))) {
    return;
  }

  if (message.target.streamType === 'browser') {
    const browserService = getBrowserService();
    if (!browserService.hasSession(sessionId)) {
      const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
      if (!normalizedAgentId) {
        throw new Error('Browser WebRTC input requires a tracked session or agentId');
      }
      await browserService.ensureSessionForAgent({
        sessionId,
        agentId: normalizedAgentId,
        windowId: message.target.windowId ?? undefined,
        ...(typeof message.target.tabId === 'number' ? { tabId: message.target.tabId } : {}),
      });
    }

    if (message.type === 'focus') {
      const switchResult = await browserService.switchToPage(sessionId, 0, {
        ...(typeof message.target.tabId === 'number' ? { tabId: message.target.tabId } : {}),
      });
      if (!switchResult.success) {
        throw new Error('Failed to focus browser target for WebRTC input');
      }
      return;
    }

    if (message.type === 'move') {
      await browserService.mouseMove(sessionId, Math.round(message.x), Math.round(message.y));
      return;
    }
    if (message.type === 'click') {
      await browserService.clickAtCoordinates(
        sessionId,
        Math.round(message.x),
        Math.round(message.y),
        {
          clickType: message.clickType ?? 'left',
          ...(typeof message.target.tabId === 'number' ? { tabId: message.target.tabId } : {}),
        }
      );
      return;
    }
    if (message.type === 'drag') {
      await browserService.mouseMove(
        sessionId,
        Math.round(message.fromX),
        Math.round(message.fromY)
      );
      await browserService.mouseDown(
        sessionId,
        Math.round(message.fromX),
        Math.round(message.fromY)
      );
      await browserService.mouseMove(sessionId, Math.round(message.toX), Math.round(message.toY));
      await browserService.mouseUp(sessionId, Math.round(message.toX), Math.round(message.toY));
      return;
    }
    if (message.type === 'scroll') {
      await browserService.scrollBy(
        sessionId,
        {
          deltaX: message.deltaX ?? 0,
          deltaY: message.deltaY ?? 0,
        },
        {
          ...(typeof message.target.tabId === 'number' ? { tabId: message.target.tabId } : {}),
          ...(typeof message.x === 'number' ? { x: Math.round(message.x) } : {}),
          ...(typeof message.y === 'number' ? { y: Math.round(message.y) } : {}),
        }
      );
      return;
    }
    if (message.type === 'type') {
      await browserService.typeWithSpecialKeys(sessionId, message.text, {
        ...(typeof message.target.tabId === 'number' ? { tabId: message.target.tabId } : {}),
      } as any);
      return;
    }
    if (message.type === 'key') {
      await browserService.typeWithSpecialKeys(sessionId, '', {
        specialKeys: [mapBrowserKey(message.key)],
        ...(typeof message.target.tabId === 'number' ? { tabId: message.target.tabId } : {}),
      } as any);
    }
    return;
  }

  try {
    await ensureDesktopWebRtcAutomationReady();
  } catch (error) {
    console.warn(
      '[remote-desktop-webrtc-input] proceeding despite desktop automation readiness check failure',
      error
    );
  }
  const desktopService = getDesktopService();

  if (message.type === 'focus') {
    const target = await resolveDesktopInputTarget(message.target);
    if (target.windowId !== null) {
      await desktopService.focusWindow(target.appId, target.windowId, target.ownerName);
    }
    return;
  }

  if (message.type === 'move') {
    const point = await toScreenPoint(message.target, message);
    console.log('[remote-desktop-webrtc-input] desktop move', {
      sessionId,
      target: message.target,
      input: { x: message.x, y: message.y },
      resolvedPoint: point,
    });
    await desktopService.moveCursor(point.x, point.y);
    return;
  }

  if (message.type === 'click') {
    const point = await toScreenPoint(message.target, message);
    console.log('[remote-desktop-webrtc-input] desktop click', {
      sessionId,
      target: message.target,
      input: { x: message.x, y: message.y, clickType: message.clickType ?? 'left' },
      resolvedPoint: point,
    });
    await desktopService.click(point.x, point.y, message.clickType ?? 'left');
    return;
  }

  if (message.type === 'drag') {
    const startPoint = await toScreenPoint(message.target, {
      x: message.fromX,
      y: message.fromY,
    });
    const endPoint = await toScreenPoint(message.target, {
      x: message.toX,
      y: message.toY,
    });
    console.log('[remote-desktop-webrtc-input] desktop drag', {
      sessionId,
      target: message.target,
      input: {
        fromX: message.fromX,
        fromY: message.fromY,
        toX: message.toX,
        toY: message.toY,
      },
      resolvedStartPoint: startPoint,
      resolvedEndPoint: endPoint,
    });
    await desktopService.drag(startPoint.x, startPoint.y, endPoint.x, endPoint.y);
    return;
  }

  if (message.type === 'scroll') {
    const primaryDelta =
      typeof message.deltaY === 'number' && message.deltaY !== 0
        ? message.deltaY
        : typeof message.deltaX === 'number'
          ? message.deltaX
          : 0;
    if (!primaryDelta) {
      return;
    }
    if (
      process.platform !== 'darwin' &&
      typeof message.x === 'number' &&
      typeof message.y === 'number'
    ) {
      const point = await toScreenPoint(message.target, { x: message.x, y: message.y });
      await desktopService.moveCursor(point.x, point.y);
    }
    const isPredominantlyVertical =
      typeof message.deltaY === 'number' &&
      Math.abs(message.deltaY) >= Math.abs(message.deltaX ?? 0);
    if (process.platform === 'darwin' && isPredominantlyVertical) {
      const pageKey = primaryDelta > 0 ? 'pagedown' : 'pageup';
      const repeatCount = Math.max(1, Math.min(4, Math.round(Math.abs(primaryDelta) / 300)));
      for (let index = 0; index < repeatCount; index += 1) {
        await desktopService.sendKeyAction({
          keys: [pageKey],
          action: 'press',
        });
      }
      return;
    }
    await desktopService.scroll(
      Math.max(1, Math.min(1000, Math.round(Math.abs(primaryDelta)))),
      typeof message.deltaY === 'number' && message.deltaY !== 0
        ? message.deltaY > 0
          ? 'down'
          : 'up'
        : (message.deltaX ?? 0) > 0
          ? 'right'
          : 'left'
    );
    return;
  }

  const target = await resolveDesktopInputTarget(message.target);
  if (target.windowId !== null) {
    await desktopService.focusWindow(target.appId, target.windowId, target.ownerName);
  }

  if (message.type === 'type') {
    await desktopService.type(message.text);
    return;
  }

  if (message.type === 'key') {
    await desktopService.sendKeyAction({
      keys: [message.key.trim().toLowerCase()],
      action: 'press',
      modifiers: message.modifiers,
    });
  }
};

export const tryDispatchDirectDesktopWebRtcInput = async (
  sessionId: string,
  message: WebRtcInputMessage
): Promise<boolean> => {
  if (process.platform !== 'darwin' || message.target.streamType !== 'desktop') {
    return false;
  }

  if (message.type === 'move') {
    const point = { x: Math.round(message.x), y: Math.round(message.y) };
    console.log('[remote-desktop-webrtc-input] direct desktop move', {
      sessionId,
      target: message.target,
      input: { x: message.x, y: message.y },
      resolvedPoint: point,
    });
    await dispatchDesktopMoveViaJxa(point.x, point.y);
    return true;
  }

  if (message.type === 'click') {
    const point = { x: Math.round(message.x), y: Math.round(message.y) };
    console.log('[remote-desktop-webrtc-input] direct desktop click', {
      sessionId,
      target: message.target,
      input: { x: message.x, y: message.y, clickType: message.clickType ?? 'left' },
      resolvedPoint: point,
    });
    await dispatchDesktopClickViaJxa(point.x, point.y, message.clickType ?? 'left');
    return true;
  }

  if (message.type === 'drag') {
    const startPoint = { x: Math.round(message.fromX), y: Math.round(message.fromY) };
    const endPoint = { x: Math.round(message.toX), y: Math.round(message.toY) };
    console.log('[remote-desktop-webrtc-input] direct desktop drag', {
      sessionId,
      target: message.target,
      input: {
        fromX: message.fromX,
        fromY: message.fromY,
        toX: message.toX,
        toY: message.toY,
      },
      resolvedStartPoint: startPoint,
      resolvedEndPoint: endPoint,
    });
    await dispatchDesktopDragViaJxa(startPoint.x, startPoint.y, endPoint.x, endPoint.y);
    return true;
  }

  return false;
};
