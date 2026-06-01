import { dispatchMacWebRtcInput } from '../../../../core/desktop/macos-webrtc-input-worker';
import type { KeyModifierState } from '../platforms/IDesktopAutomation';
import type { ClickActionType } from '../types';

export const canUseDirectMacInput = (): boolean => process.platform === 'darwin';

export const isUncertainDirectMacInputError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    /timed out/i.test(message) ||
    /exited/i.test(message) ||
    /not writable/i.test(message) ||
    /write EPIPE/i.test(message) ||
    /ECONNRESET/i.test(message)
  );
};

export const dispatchDirectMacMove = async (x: number, y: number): Promise<void> => {
  if (!canUseDirectMacInput()) {
    throw new Error('Direct macOS input is only available on macOS');
  }
  await dispatchMacWebRtcInput({ type: 'move', x: Math.round(x), y: Math.round(y) });
};

export const dispatchDirectMacClick = async (
  x: number,
  y: number,
  clickType: ClickActionType,
  pid?: number | null
): Promise<boolean> => {
  if (!canUseDirectMacInput()) {
    return false;
  }
  if (clickType === 'touchpad_expand') {
    return false;
  }
  await dispatchMacWebRtcInput({
    type: 'click',
    x: Math.round(x),
    y: Math.round(y),
    clickType: clickType === 'double' ? 'double' : clickType === 'right' ? 'right' : 'left',
    ...(pid && pid > 0 ? { pid } : {}),
  });
  return true;
};

export const dispatchDirectMacDrag = async (
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  pid?: number | null
): Promise<boolean> => {
  if (!canUseDirectMacInput()) {
    return false;
  }
  await dispatchMacWebRtcInput({
    type: 'drag',
    fromX: Math.round(fromX),
    fromY: Math.round(fromY),
    toX: Math.round(toX),
    toY: Math.round(toY),
    ...(pid && pid > 0 ? { pid } : {}),
  });
  return true;
};

export const dispatchDirectMacScroll = async (options: {
  amount: number;
  direction: 'up' | 'down' | 'left' | 'right';
  x?: number;
  y?: number;
  pid?: number | null;
}): Promise<boolean> => {
  if (!canUseDirectMacInput()) {
    return false;
  }
  const amount = Math.max(1, Math.min(1000, Math.round(Math.abs(options.amount))));
  const deltaY = options.direction === 'down' ? amount : options.direction === 'up' ? -amount : 0;
  const deltaX =
    options.direction === 'right' ? amount : options.direction === 'left' ? -amount : 0;
  await dispatchMacWebRtcInput({
    type: 'scroll',
    deltaX,
    deltaY,
    ...(typeof options.x === 'number' ? { x: Math.round(options.x) } : {}),
    ...(typeof options.y === 'number' ? { y: Math.round(options.y) } : {}),
    ...(options.pid && options.pid > 0 ? { pid: options.pid } : {}),
  });
  return true;
};

export const dispatchDirectMacType = async (
  text: string,
  pid?: number | null
): Promise<boolean> => {
  if (!canUseDirectMacInput()) {
    return false;
  }
  await dispatchMacWebRtcInput({ type: 'type', text, ...(pid && pid > 0 ? { pid } : {}) });
  return true;
};

export const dispatchDirectMacKey = async (options: {
  key: string;
  event?: 'press' | 'down' | 'up';
  holdMs?: number;
  modifiers?: KeyModifierState;
  pid?: number | null;
}): Promise<boolean> => {
  if (!canUseDirectMacInput()) {
    return false;
  }
  await dispatchMacWebRtcInput({
    type: 'key',
    key: options.key,
    keyEvent: options.event ?? 'press',
    ...(typeof options.holdMs === 'number'
      ? { holdMs: Math.max(0, Math.round(options.holdMs)) }
      : {}),
    modifiers: options.modifiers,
    ...(options.pid && options.pid > 0 ? { pid: options.pid } : {}),
  });
  return true;
};
