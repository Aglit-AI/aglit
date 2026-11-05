import type { components } from '@aglit-ai/types/generated/device-adapter-api';
import type { RegisteredDeviceConnection } from '@aglit-ai/types/device-registration';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { IphoneTool } from '../tool/first-party-providers/iphone/tools/iphone-tool';
import { AndroidTool } from '../tool/first-party-providers/android/tools/android-tool';

export type DeviceCommand = components['schemas']['DeviceAdapterCommand'];
export type DeviceAdapterManifest = components['schemas']['DeviceAdapterManifest'];
export type DeviceFrame = { width: number; height: number };
export type DeviceInputContext = { frame?: DeviceFrame; execution?: ToolExecutionContext };

/** Host-private interface. Obtain the connection from current assignment admission;
 * adapter identity and a localhost endpoint never confer remote authority. */
export interface DeviceControlAdapter {
  manifest(): Promise<DeviceAdapterManifest>;
  capture(): Promise<Buffer>;
  video(signal: AbortSignal): Promise<ReadableStream<Uint8Array>>;
  input(command: DeviceCommand, context?: DeviceInputContext): Promise<void>;
}

type NativeConnection = Extract<RegisteredDeviceConnection, { transport: 'ios_bridge' | 'adb' }>;

/** Presets wrap the working physical transports; simulators use the same methods
 * with their exact runtime identity. No implicit host, serial or companion selection. */
export class NativeDeviceControlAdapter implements DeviceControlAdapter {
  constructor(private readonly connection: NativeConnection) {}

  async manifest(): Promise<DeviceAdapterManifest> {
    const c = this.connection;
    const simulator = c.transport === 'ios_bridge' && Boolean(c.simulatorRuntimeId);
    const capabilities = simulator && c.transport === 'ios_bridge'
      ? await new IphoneTool().registeredSimulatorCapabilities(c) : ['pointer_input', 'text_input', 'hardware_buttons'];
    const input: DeviceAdapterManifest['input'] = [
      ...(capabilities.includes('pointer_input') ? ['tap', 'swipe'] as const : []),
      ...(capabilities.includes('text_input') ? ['text', 'key'] as const : []),
      ...(capabilities.includes('hardware_buttons') ? ['button'] as const : []),
    ];
    return { protocol: 'aglit-device-adapter-v1', hostDeviceId: c.hostDeviceId,
      nativeId: c.transport === 'adb' ? c.serial : c.udid,
      display: { capture: 'image/png', video: simulator ? 'none' : 'aglit-native-video-v1' },
      input,
      buttons: (input.includes('button') ? c.transport === 'adb' ? ['home', 'back', 'power', 'volume_up', 'volume_down'] :
        ['home', 'lock', 'volume_up', 'volume_down'] : []).map(id => ({ id,
          label: id.replace(/_/g, ' '), confirmationRequired: false })) };
  }

  capture(): Promise<Buffer> {
    const c = this.connection;
    return c.transport === 'ios_bridge' ? new IphoneTool().captureRegisteredScreen(c) :
      new AndroidTool().captureRegisteredScreen(c);
  }

  video(signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const c = this.connection;
    return c.transport === 'ios_bridge' ? new IphoneTool().openRegisteredVideo(c, signal) :
      new AndroidTool().openRegisteredVideo(c, signal);
  }

  async input(command: DeviceCommand, context: DeviceInputContext = {}): Promise<void> {
    const c = this.connection;
    if (!(await this.manifest()).input.includes(command.type)) throw Error('Device input setup is incomplete');
    let action: string;
    let args: Record<string, unknown>;
    switch (command.type) {
      case 'tap': action = 'tap'; args = { x: command.x, y: command.y }; break;
      case 'swipe': action = 'swipe'; args = { startX: command.startX, startY: command.startY,
        endX: command.endX, endY: command.endY }; break;
      case 'text': action = 'type'; args = { text: command.text }; break;
      case 'key':
        if (command.key === 'backspace' && c.transport === 'adb') {
          action = 'press'; args = { button: '67' };
        } else { action = 'type'; args = { text: command.key === 'enter' ? '\n' :
          command.key === 'tab' ? '\t' : '\uE003' }; }
        break;
      case 'button': {
        const id = command.action === 'back' ? (c.transport === 'adb' ? 'back' : 'home') :
          command.action === 'lock' ? (c.transport === 'adb' ? 'power' : 'lock') : command.action;
        if (!(await this.manifest()).buttons.some(button => button.id === id))
          throw Error('Unsupported device button');
        action = 'press'; args = { button: id.replace(/_/g, '-') }; break;
      }
      default: throw Error('Unsupported device command');
    }
    if (c.transport === 'ios_bridge') {
      await new IphoneTool().executeRegisteredAction(action, { ...args, ...(context.frame ? {
        coordinateSpaceWidth: context.frame.width, coordinateSpaceHeight: context.frame.height } : {}) }, c, context.execution);
    } else await new AndroidTool().executeRegisteredAction(action, args, c, context.execution);
  }
}
