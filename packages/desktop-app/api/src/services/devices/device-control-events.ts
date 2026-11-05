import type { DeviceControlEvent, DeviceControlInterface, DeviceControlAdapter } from '@aglit-ai/types/device-control';

type NativeDispatch<T> = (action: string, args: Record<string, unknown>) => Promise<T>;
export type DeviceControlGeometry = { width: number; height: number };

/** Thin on-event adapter used by tools and WebRTC. Native credentials, exact
 * target selection, authorization and process ownership stay in the caller. */
const nativeControl = require('../../../../scripts/iphone/host-device-control-events.cjs') as {
  dispatchDeviceControlEvent<T>(event: DeviceControlEvent, platform: 'ios' | 'android',
    dispatch: NativeDispatch<T>, frame?: DeviceControlGeometry): Promise<T | undefined>;
};
export const dispatchDeviceControlEvent = nativeControl.dispatchDeviceControlEvent;

/** Compatibility at the existing p1_* boundary, not a second viewer protocol.
 * Accessibility selectors, app lifecycle and native-only actions stay intact. */
export function deviceEventForNativeAction(action: string, args: Record<string, unknown>): DeviceControlEvent | null {
  const numeric = (...keys: string[]) => keys.every(key => typeof args[key] === 'number' && Number.isFinite(args[key]));
  if (action === 'tap' && numeric('x', 'y') && !args.selector) return { type: 'click', x: args.x as number, y: args.y as number };
  if (action === 'swipe' && numeric('startX', 'startY', 'endX', 'endY')) return { type: 'drag', fromX: args.startX as number, fromY: args.startY as number, toX: args.endX as number, toY: args.endY as number };
  if (action === 'type' && typeof args.text === 'string') return { type: 'type', text: args.text };
  const keys: Record<string, string> = { home: 'Home', back: 'Escape', 'volume-up': 'VolumeUp', 'volume-down': 'VolumeDown' };
  if (action === 'press' && typeof args.button === 'string' && keys[args.button]) return { type: 'key', key: keys[args.button] };
  return null;
}

export async function dispatchNativeDeviceAction<T>(platform: 'ios' | 'android', action: string,
  args: Record<string, unknown>, dispatch: NativeDispatch<T>): Promise<T> {
  const event = deviceEventForNativeAction(action, args);
  if (!event || (platform === 'ios' && action === 'press' && args.button === 'back')) return dispatch(action, args);
  const result = await dispatchDeviceControlEvent(event, platform, (nativeAction, nativeArgs) =>
    dispatch(nativeAction, { ...args, ...nativeArgs }));
  if (result === undefined) throw Error('Device action returned no completion');
  return result;
}

/** Bind a declared interface to any existing local implementation. */
export function createDeviceControlAdapter(definition: DeviceControlInterface, platform: 'ios' | 'android',
  dispatch: NativeDispatch<unknown>, frame?: DeviceControlGeometry): DeviceControlAdapter {
  return { ...definition, onInput(event) {
    if (!definition.inputs.includes(event.type)) throw Error('This device does not support that input event');
    return dispatchDeviceControlEvent(event, platform, dispatch, frame);
  } };
}
