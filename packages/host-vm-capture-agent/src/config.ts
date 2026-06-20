import type { HostVmCaptureConfig, HostVmAdapterKind } from './types.js';

const readPositiveInt = (value: string | undefined, fallback: number): number => {
  const parsed = Number.parseInt(value || '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const readAdapter = (value: string | undefined): HostVmAdapterKind | 'auto' => {
  if (value === 'tart' || value === 'hyperv' || value === 'qemu' || value === 'window') {
    return value;
  }
  return 'auto';
};

const readOptionalString = (value: string | undefined): string | null => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed.length > 0 ? trimmed : null;
};

const readBounds = (value: string | undefined): HostVmCaptureConfig['windowBounds'] => {
  const parts = (value || '')
    .split(',')
    .map(part => Number.parseInt(part.trim(), 10));
  if (parts.length !== 4 || parts.some(part => !Number.isFinite(part))) {
    return null;
  }
  const [x, y, width, height] = parts;
  if (width! <= 0 || height! <= 0) {
    return null;
  }
  return { x: x!, y: y!, width: width!, height: height! };
};

export const readConfigFromEnv = (): HostVmCaptureConfig => ({
  bindHost: process.env.AGLIT_HOST_VM_CAPTURE_BIND || '127.0.0.1',
  port: readPositiveInt(process.env.AGLIT_HOST_VM_CAPTURE_PORT, 51874),
  token: process.env.AGLIT_HOST_VM_CAPTURE_TOKEN || '',
  adapter: readAdapter(process.env.AGLIT_HOST_VM_CAPTURE_ADAPTER),
  vmName: readOptionalString(process.env.AGLIT_HOST_VM_CAPTURE_VM_NAME),
  windowTitle: readOptionalString(process.env.AGLIT_HOST_VM_CAPTURE_WINDOW_TITLE),
  windowBounds: readBounds(process.env.AGLIT_HOST_VM_CAPTURE_BOUNDS),
  captureTimeoutMs: readPositiveInt(process.env.AGLIT_HOST_VM_CAPTURE_TIMEOUT_MS, 5000),
});
