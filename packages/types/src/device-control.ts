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

export type WebRtcInputCoordinateSystem = 'viewport' | 'window' | 'display' | 'screen';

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
  icon: 'home' | 'back' | 'power' | 'volume-up' | 'volume-down';
  event: Extract<DeviceControlEvent, { type: 'key' }>;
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
