export type HostVmAdapterKind = 'tart' | 'hyperv' | 'qemu' | 'window';

export type HostVmCaptureConfig = {
  bindHost: string;
  port: number;
  token: string;
  adapter: HostVmAdapterKind | 'auto';
  vmName: string | null;
  windowTitle: string | null;
  windowBounds: HostVmWindowBounds | null;
  captureTimeoutMs: number;
};

export type HostVmWindowBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type HostVmHealth = {
  ok: boolean;
  adapter: HostVmAdapterKind;
  platform: NodeJS.Platform;
  vmName: string | null;
  windowTitle: string | null;
  bounds: HostVmWindowBounds | null;
  message?: string;
};

export type HostVmFrame = {
  ok: true;
  adapter: HostVmAdapterKind;
  capturedAt: string;
  contentType: 'image/png';
  width: number;
  height: number;
  png: Buffer;
};

export type HostVmInputEvent =
  | {
      type: 'move' | 'click' | 'mouseDown' | 'mouseUp';
      x: number;
      y: number;
      button?: 'left' | 'right';
    }
  | {
      type: 'drag';
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      button?: 'left' | 'right';
    }
  | {
      type: 'scroll';
      x?: number;
      y?: number;
      deltaX?: number;
      deltaY?: number;
    }
  | {
      type: 'key';
      key: string;
      modifiers?: {
        shift?: boolean;
        control?: boolean;
        option?: boolean;
        alt?: boolean;
        command?: boolean;
        meta?: boolean;
      };
    }
  | {
      type: 'type';
      text: string;
      sensitive?: boolean;
    };

export type HostVmInputResult = {
  ok: boolean;
  adapter: HostVmAdapterKind;
  handled: boolean;
  message?: string;
};

export interface HostVmCaptureAdapter {
  readonly kind: HostVmAdapterKind;
  health(): Promise<HostVmHealth>;
  captureFrame(): Promise<HostVmFrame>;
  dispatchInput(event: HostVmInputEvent): Promise<HostVmInputResult>;
}
