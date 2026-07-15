import { resolveSessionAssetSrc, SecureImage } from '@/components/shared/SecureMedia';
import { memo } from 'react';
import {
  CheckCircle2,
  CircleAlert,
  Radio,
  Smartphone,
  TabletSmartphone,
} from 'lucide-react';
import { KeyValueGrid, type KeyValueRow } from '../browserPreviewUtils';
import { RequestHeader } from '../components/BaseToolPreview';
import { extractTypedOutput, type ToolRequestProps, type ToolResponseProps } from '../shared';

export type MobileDevicePlatform = 'ios' | 'android';

const ACTION_LABELS: Record<string, string> = {
  status: 'Check device status',
  list: 'List connected devices',
  screenshot: 'Capture screen',
  diagnose: 'Diagnose device',
  screenshot_series: 'Capture screenshot series',
  stream: 'Start device stream',
  lock: 'Lock device',
  wake: 'Wake device',
  unlock: 'Unlock device',
  install: 'Install app',
  launch: 'Launch app',
  launch_dev_client: 'Launch development client',
  start_metro_proxy: 'Start Metro proxy',
  tap: 'Tap screen',
  tap_and_watch: 'Tap and watch',
  type: 'Type text',
  set_value: 'Set field value',
  swipe: 'Swipe screen',
  press: 'Press control',
  source: 'Read accessibility tree',
};

const readString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

const readNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const formatAction = (action: string): string =>
  ACTION_LABELS[action] ??
  action
    .split('_')
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');

const platformLabel = (platform: MobileDevicePlatform): string =>
  platform === 'ios' ? 'iPhone' : 'Android';

const fileName = (value: unknown): string | undefined => {
  const path = readString(value);
  return path?.split(/[\\/]/).filter(Boolean).pop();
};

const compactText = (value: unknown, limit = 140): string | undefined => {
  const valueText = readString(value);
  if (!valueText) return undefined;
  return valueText.length > limit ? `${valueText.slice(0, limit - 1)}…` : valueText;
};

const coordinate = (args: Record<string, unknown>): string | undefined => {
  const x = readNumber(args.x);
  const y = readNumber(args.y);
  return x !== undefined && y !== undefined ? `${x}, ${y}` : undefined;
};

const swipe = (args: Record<string, unknown>): string | undefined => {
  const startX = readNumber(args.startX);
  const startY = readNumber(args.startY);
  const endX = readNumber(args.endX);
  const endY = readNumber(args.endY);
  return startX !== undefined && startY !== undefined && endX !== undefined && endY !== undefined
    ? `${startX}, ${startY} → ${endX}, ${endY}`
    : undefined;
};

const requestRows = (
  platform: MobileDevicePlatform,
  args: Record<string, unknown>
): KeyValueRow[] => [
  {
    label: 'Device',
    value:
      platform === 'ios'
        ? readString(args.udid) ?? 'Connected iPhone'
        : readString(args.serial) ?? 'Connected Android',
    mono: Boolean(readString(platform === 'ios' ? args.udid : args.serial)),
  },
  { label: 'App', value: readString(args.bundleId) ?? readString(args.packageName), mono: true },
  { label: 'Activity', value: readString(args.activity), mono: true },
  { label: 'App file', value: fileName(args.appPath), mono: true },
  { label: 'Deep link', value: compactText(args.url), mono: true },
  { label: 'Position', value: coordinate(args), mono: true },
  { label: 'Gesture', value: swipe(args), mono: true },
  { label: 'Button', value: readString(args.button) },
  { label: 'Selector', value: readString(args.selector), mono: true },
  { label: 'Text', value: compactText(args.text) ?? compactText(args.value) },
  { label: 'Captures', value: readNumber(args.count) },
  { label: 'Frame rate', value: readNumber(args.fps) ?? readNumber(args.maxFps) },
  {
    label: 'Proxy',
    value: readString(args.targetHost)
      ? `${readString(args.targetHost)}:${readNumber(args.targetPort) ?? 8081}`
      : undefined,
    mono: true,
  },
];

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const screenshotPath = (
  output: Record<string, unknown> | null,
  meta?: Record<string, unknown>
): string | undefined => {
  const screenshot = asRecord(output?.screenshot);
  const captures = Array.isArray(output?.captures) ? output.captures : [];
  const lastCapture = [...captures]
    .reverse()
    .map(asRecord)
    .find(capture => readString(capture?.outputPath));
  const metaFrame =
    asRecord(meta?.afterFrame) ?? asRecord(meta?.latestFrame) ?? asRecord(meta?.beforeFrame);
  return (
    readString(output?.outputPath) ??
    readString(screenshot?.outputPath) ??
    readString(lastCapture?.outputPath) ??
    readString(metaFrame?.path)
  );
};

const responseRows = (
  platform: MobileDevicePlatform,
  output: Record<string, unknown> | null
): KeyValueRow[] => {
  const devices = Array.isArray(output?.devices) ? output.devices : [];
  const device = asRecord(output?.device);
  const status = asRecord(output?.status);
  return [
    {
      label: 'Device',
      value:
        readString(platform === 'ios' ? output?.udid : output?.serial) ??
        readString(platform === 'ios' ? device?.udid : device?.serial),
      mono: true,
    },
    { label: 'Connected', value: devices.length > 0 ? devices.length : undefined },
    { label: 'State', value: readString(status?.state) ?? readString(output?.backlightState) },
    { label: 'Stream', value: readString(output?.streamUrl) ? 'Ready' : undefined },
    { label: 'Visual change', value: output?.visualChangeDetected },
  ];
};

export const MobileDeviceRequest = memo(
  ({ platform, args }: ToolRequestProps & { platform: MobileDevicePlatform }) => {
    const action = readString(args.action) ?? 'status';
    const Icon = platform === 'ios' ? Smartphone : TabletSmartphone;
    return (
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-500/10 text-sky-300">
            <Icon size={15} aria-hidden="true" />
          </span>
          <RequestHeader
            title={`${platformLabel(platform)} · ${formatAction(action)}`}
            reason={readString(args.x_aglit_ai_tool_reason)}
          />
        </div>
        <KeyValueGrid rows={requestRows(platform, args)} valueLineClamp={2} />
      </div>
    );
  }
);
MobileDeviceRequest.displayName = 'MobileDeviceRequest';

export const MobileDeviceResponse = memo(
  ({
    platform,
    args,
    result,
    isError,
    _meta,
  }: ToolResponseProps & { platform: MobileDevicePlatform }) => {
    const action = readString(args.action) ?? 'status';
    const output = extractTypedOutput<Record<string, unknown>>(result, _meta);
    const success = output?.success !== false && !isError;
    const path = screenshotPath(output, _meta);
    const imageSrc = path
      ? resolveSessionAssetSrc([path]) ?? (/^(?:data:|https?:)/i.test(path) ? path : null)
      : null;
    const error = readString(output?.error);
    const Icon = success ? CheckCircle2 : CircleAlert;
    const isStream = action === 'stream' && success;
    return (
      <div className="space-y-2">
        <div
          className={`flex items-center gap-2 ${success ? 'text-emerald-300' : 'text-rose-300'}`}
        >
          <Icon size={14} aria-hidden="true" />
          <span className="text-xs font-medium">
            {platformLabel(platform)} · {formatAction(action)} {success ? 'complete' : 'failed'}
          </span>
          {isStream && <Radio size={12} className="text-sky-300" aria-label="Stream ready" />}
        </div>
        {error && <p className="text-[10px] text-rose-300">{error}</p>}
        <KeyValueGrid rows={responseRows(platform, output)} valueLineClamp={2} />
        {imageSrc && (
          <div className="overflow-hidden rounded-xl border border-slate-700/60 bg-slate-950">
            <SecureImage
              src={imageSrc}
              alt={`${platformLabel(platform)} ${formatAction(action)} result`}
              className="max-h-[220px] w-full object-contain"
              loading="lazy"
            />
          </div>
        )}
      </div>
    );
  }
);
MobileDeviceResponse.displayName = 'MobileDeviceResponse';