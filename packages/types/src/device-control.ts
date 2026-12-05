export type WebRtcInputTarget = {
  registeredDeviceId?: string;
  streamType: 'desktop' | 'app' | 'browser';
  chatSessionId: string;
  streamId: string;
  webrtcSessionId: string;
  appId?: string;
  windowId?: string;
  tabId?: number;
  displayId?: number;
  resolvedAppId?: string;
  resolvedWindowId?: number;
  resolvedProcessId?: number;
};

// Integer units from 0 to 10,000 on each axis of the exact registered app window.
export const WEBRTC_NORMALIZED_WINDOW_UNITS = 10_000;
export type WebRtcInputCoordinateSystem = 'viewport' | 'window' | 'windowNormalized' | 'display' | 'screen';

// Versioned HTTP-only wire event. Older hosts reject this type before any file write.
export type WebRtcFileDropChunkV1 = {
  type: 'fileDropChunkV1';
  target: WebRtcInputTarget;
  transferId: string;
  chunkIndex: number;
  chunkCount: number;
  name: string;
  mimeType?: string;
  size: number;
  dataBase64: string;
  x?: number;
  y?: number;
  coordinateSystem?: WebRtcInputCoordinateSystem;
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
      coordinateSystem?: WebRtcInputCoordinateSystem;
    }
  | {
      type: 'mouseDown';
      target: WebRtcInputTarget;
      x: number;
      y: number;
      clickType?: 'left' | 'right';
      coordinateSystem?: WebRtcInputCoordinateSystem;
    }
  | {
      type: 'mouseUp';
      target: WebRtcInputTarget;
      x: number;
      y: number;
      clickType?: 'left' | 'right';
      coordinateSystem?: WebRtcInputCoordinateSystem;
    }
  | {
      type: 'mouseDrag';
      target: WebRtcInputTarget;
      x: number;
      y: number;
      clickType?: 'left' | 'right';
      coordinateSystem?: WebRtcInputCoordinateSystem;
    }
  | {
      type: 'click';
      target: WebRtcInputTarget;
      x: number;
      y: number;
      clickType?: 'left' | 'right' | 'double';
      coordinateSystem?: WebRtcInputCoordinateSystem;
    }
  | {
      type: 'drag';
      target: WebRtcInputTarget;
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      coordinateSystem?: WebRtcInputCoordinateSystem;
    }
  | {
      type: 'scroll';
      target: WebRtcInputTarget;
      deltaX?: number;
      deltaY?: number;
      x?: number;
      y?: number;
      coordinateSystem?: WebRtcInputCoordinateSystem;
    }
  | {
      type: 'gesture';
      target: WebRtcInputTarget;
      gestureType: 'touchpad_expand' | 'show_desktop';
      x?: number;
      y?: number;
      coordinateSystem?: WebRtcInputCoordinateSystem;
    }
  | {
      type: 'type';
      target: WebRtcInputTarget;
      text: string;
      sensitive?: boolean;
    }
  | {
      type: 'clipboard';
      target: WebRtcInputTarget;
      text: string;
      sensitive?: boolean;
    }
  | {
      type: 'key';
      target: WebRtcInputTarget;
      key: string;
      repeat?: number;
      keyEvent?: 'press' | 'down' | 'up';
      keyHoldId?: string;
      keyHoldRenew?: true;
      modifiers?: {
        shift?: boolean;
        control?: boolean;
        option?: boolean;
        command?: boolean;
      };
    }
  | {
      type: 'fileDrop';
      target: WebRtcInputTarget;
      name: string;
      mimeType?: string;
      size?: number;
      dataBase64?: string;
      x?: number;
      y?: number;
      coordinateSystem?: WebRtcInputCoordinateSystem;
    };

/** The desktop stream command vocabulary, without its already-admitted routing envelope. */
export type DeviceControlEvent = WebRtcInputMessage extends infer E
  ? E extends WebRtcInputMessage ? Omit<E, 'target'> : never : never;
export type DeviceControlAction = {
  id: string;
  label: string;
  icon: 'home' | 'back' | 'power' | 'volume-up' | 'volume-down' | 'camera' | 'play' | 'pause' | 'stop' | 'refresh' | 'settings' | 'custom';
  event: Pick<Extract<DeviceControlEvent, { type: 'key' }>, 'type' | 'key' | 'repeat' | 'modifiers'> & { keyEvent?: 'press' };
};
export interface DeviceControlInterface {
  inputs: readonly DeviceControlEvent['type'][];
  actions: readonly DeviceControlAction[];
}

/** A localhost/native adapter binds events to its own existing implementation. */
export interface DeviceControlAdapter extends DeviceControlInterface {
  onInput(event: DeviceControlEvent): Promise<unknown>;
}


/** Presets declare supported events; the viewer never needs native command names. */
export function phoneControlInterface(platform: 'ios' | 'android', capabilities: readonly string[]): DeviceControlInterface {
  const inputs: DeviceControlEvent['type'][] = ['focus'];
  if (capabilities.includes('pointer_input')) inputs.push('click', 'drag', 'scroll', 'mouseDown', 'mouseUp', 'move', 'mouseDrag');
  if (capabilities.includes('text_input')) inputs.push('type', 'key');
  const actions: DeviceControlAction[] = capabilities.includes('hardware_buttons') ? [
    ...(platform === 'android' ? [{ id: 'back', label: 'Back', icon: 'back' as const, event: { type: 'key' as const, key: 'Escape' } }] : []),
    { id: 'home', label: 'Home', icon: 'home', event: { type: 'key', key: 'Home' } },
    { id: 'lock', label: 'Lock', icon: 'power', event: { type: 'key', key: 'Lock' } },
    { id: 'volume-up', label: 'Volume up', icon: 'volume-up', event: { type: 'key', key: 'VolumeUp' } },
    { id: 'volume-down', label: 'Volume down', icon: 'volume-down', event: { type: 'key', key: 'VolumeDown' } },
  ] : [];
  if (actions.length) { if (!inputs.includes('key')) inputs.push('key'); inputs.push('gesture'); }
  return { inputs, actions };
}

/** App-backed peripherals reuse desktop events while declaring only implemented inputs. */
export function appControlInterface(capabilities: readonly string[]): DeviceControlInterface {
  const inputs: DeviceControlEvent['type'][] = ['focus'];
  if (capabilities.includes('pointer_input'))
    inputs.push('move', 'mouseDown', 'mouseUp', 'mouseDrag', 'click', 'drag', 'scroll');
  if (capabilities.includes('text_input')) inputs.push('type', 'key', 'clipboard');
  return { inputs, actions: [] };
}

/** Validate declarations at persistence and public projection boundaries. No routing or code. */
export function parseDeviceControlInterface(value: unknown): {inputs: DeviceControlEvent['type'][]; actions: DeviceControlAction[]} {
  const fail = (): never => { throw Error('Invalid device control interface'); };
  const object = (entry: unknown): Record<string, unknown> =>
    entry && typeof entry === 'object' && !Array.isArray(entry) ? entry as Record<string, unknown> : fail();
  const fields = (entry: Record<string, unknown>, allowed: string[]) => {
    if (Object.keys(entry).some(key => !allowed.includes(key))) fail();
  };
  const source = object(value); fields(source, ['inputs', 'actions']);
  const events = ['focus','move','mouseDown','mouseUp','mouseDrag','click','drag','scroll','gesture','type','key','clipboard','fileDrop'];
  if (!Array.isArray(source.inputs) || source.inputs.length > events.length ||
      source.inputs.some(input => typeof input !== 'string' || !events.includes(input)) ||
      new Set(source.inputs).size !== source.inputs.length || !Array.isArray(source.actions) || source.actions.length > 16) fail();
  const ids = new Set<string>();
  const actions = (source.actions as unknown[]).map(value => {
    const action = object(value); fields(action, ['id','label','icon','event']);
    if (typeof action.id !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(action.id) || ids.has(action.id) ||
        typeof action.label !== 'string' || !action.label.trim() || action.label.length > 80 ||
        !['home','back','power','volume-up','volume-down','camera','play','pause','stop','refresh','settings','custom'].includes(String(action.icon))) fail();
    ids.add(action.id as string);
    const event = object(action.event); fields(event, ['type','key','repeat','keyEvent','modifiers']);
    if (event.type !== 'key' || typeof event.key !== 'string' || !event.key.trim() || event.key.length > 128 ||
        event.keyEvent !== undefined && event.keyEvent !== 'press' ||
        event.repeat !== undefined && (!Number.isInteger(event.repeat) || Number(event.repeat) < 1 || Number(event.repeat) > 32)) fail();
    let modifiers: Extract<DeviceControlEvent,{type:'key'}>['modifiers'];
    if (event.modifiers !== undefined) {
      const value = object(event.modifiers); fields(value, ['shift','control','option','command']);
      if (Object.values(value).some(flag => typeof flag !== 'boolean')) fail();
      modifiers = { ...value };
    }
    return {id:action.id as string, label:action.label as string, icon:action.icon as DeviceControlAction['icon'],
      event:{type:'key' as const,key:event.key as string,
        ...(event.keyEvent ? {keyEvent:'press' as const} : {}),
        ...(event.repeat !== undefined ? {repeat:Number(event.repeat)} : {}), ...(modifiers ? {modifiers} : {})}};
  });
  if (actions.length && !(source.inputs as string[]).includes('key')) fail();
  return {inputs:[...source.inputs as DeviceControlEvent['type'][]], actions};
}

/** Host signaling reports the outcome of registered input without echoing it. */
export type RegisteredDeviceInputWarning = 'unconfirmed' | 'iphone-approval-required';
