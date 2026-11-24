import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import { memo, useState } from 'react';

import {
  CheckCircle2,
  CircleAlert,
  Maximize2,
  Radio,
  Smartphone,
  TabletSmartphone,
  X,
} from 'lucide-react';

import { ScreenshotPreview } from '../../tool-previews/screenshot-preview';
import { KeyValueGrid, type KeyValueRow } from '../browserPreviewUtils';
import { RequestHeader } from '../components/BaseToolPreview';
import { type ToolRequestProps, type ToolResponseProps, extractTypedOutput } from '../shared';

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
        ? (readString(args.udid) ?? 'Connected iPhone')
        : (readString(args.serial) ?? 'Connected Android'),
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
      <div className="space-y-1.5 text-black">
        <RequestHeader
          icon={<Icon size={12} aria-hidden="true" />}
          title={`${platformLabel(platform)} · ${formatAction(action)}`}
          reason={readString(args.x_aglit_ai_tool_reason)}
        />
        <KeyValueGrid rows={requestRows(platform, args)} valueLineClamp={2} />
      </div>
    );
  }
);
MobileDeviceRequest.displayName = 'MobileDeviceRequest';

interface IPhoneControlDialogProps {
  controlUrl: string;
  isOpen: boolean;
  onClose: () => void;
}

const IPhoneControlDialog = memo(function IPhoneControlDialog({
  controlUrl,
  isOpen,
  onClose,
}: IPhoneControlDialogProps) {
  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="aglit-motion-fade fixed inset-0 z-[100020] flex items-center justify-center bg-black/35 px-3 py-4 sm:px-6 sm:py-8"
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="iphone-controls-title"
        data-appearance-surface="dialog"
        data-dialog-layout="modal"
        className="aglit-motion-dialog flex max-h-[92vh] w-[min(94vw,32rem)] flex-col overflow-hidden rounded-[22px] border border-neutral-200 bg-white text-neutral-950 shadow-[0_28px_84px_-38px_rgba(15,23,42,0.35)]"
      >
        <header className="relative border-b border-neutral-200 px-4 py-3">
          <h2
            id="iphone-controls-title"
            className="inline-flex items-center gap-2 pr-10 text-sm font-semibold"
          >
            <Smartphone className="h-4 w-4" aria-hidden="true" />
            iPhone controls
          </h2>
          <p className="mt-1 text-[11px] leading-4 text-neutral-600">
            Interact with the connected iPhone without leaving the chat.
          </p>
          <button
            type="button"
            className="absolute right-2.5 top-2.5 inline-flex h-7 w-7 items-center justify-center rounded-full border border-neutral-200 bg-white text-neutral-600 transition hover:bg-neutral-50 hover:text-neutral-950"
            onClick={onClose}
            aria-label="Close iPhone controls"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>
        <div className="min-h-0 flex-1 bg-neutral-950 p-2">
          <iframe
            title="iPhone live controls"
            src={controlUrl}
            className="h-[min(76vh,52rem)] w-full rounded-[18px] border-0 bg-black"
            allow="clipboard-read; clipboard-write"
            referrerPolicy="no-referrer"
          />
        </div>
      </section>
    </div>
  );
});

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
    const isStream = action === 'stream' && success;
    const streamUrl = isStream ? readString(output?.streamUrl) : undefined;
    const path = screenshotPath(output, _meta);
    const imageSrc = path
      ? (resolveSessionAssetSrc([path]) ?? (/^(?:data:|https?:)/i.test(path) ? path : null))
      : (streamUrl ?? null);
    const error = readString(output?.error);
    const Icon = success ? CheckCircle2 : CircleAlert;
    const controlUrl = platform === 'ios' && isStream ? readString(output?.controlUrl) : undefined;
    const [isControlDialogOpen, setIsControlDialogOpen] = useState(false);
    const preview = (
      <ScreenshotPreview
        screenshotUrl={imageSrc ?? undefined}
        icon={isStream ? <Radio size={12} aria-label="Stream ready" /> : <Icon size={12} />}
        title={`${platformLabel(platform)} · ${formatAction(action)} ${success ? 'complete' : 'failed'}`}
        description={error ? <span className="text-[10px] text-black/65">{error}</span> : undefined}
      >
        <KeyValueGrid rows={responseRows(platform, output)} valueLineClamp={2} />
      </ScreenshotPreview>
    );

    if (controlUrl) {
      return (
        <>
          <button
            type="button"
            className="group block w-full rounded-xl text-left outline-none ring-offset-2 transition hover:bg-neutral-50 focus-visible:ring-2 focus-visible:ring-neutral-950"
            onClick={() => setIsControlDialogOpen(true)}
            aria-label="Open iPhone controls"
          >
            {preview}
            <span className="mt-2 inline-flex items-center gap-1 text-[10px] font-medium text-neutral-600 transition group-hover:text-neutral-950">
              <Maximize2 className="h-3 w-3" aria-hidden="true" />
              Open iPhone controls
            </span>
          </button>
          <IPhoneControlDialog
            controlUrl={controlUrl}
            isOpen={isControlDialogOpen}
            onClose={() => setIsControlDialogOpen(false)}
          />
        </>
      );
    }

    return preview;
  }
);
MobileDeviceResponse.displayName = 'MobileDeviceResponse';
