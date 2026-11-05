import { NativeModules } from 'react-native';

const launch = Math.random().toString(36).slice(2, 10);
let remaining = 80;
/** Private Metro receipts work over the network without a USB log collector. */
export function reportMobileDevVoice(stage: string, fields: Record<string, string | number | boolean | null> = {}) {
  if (!__DEV__ || remaining-- <= 0) return;
  const script = NativeModules.SourceCode?.scriptURL ?? NativeModules.SourceCode?.getConstants?.()?.scriptURL;
  try { if (new URL(script).hostname !== 'metro.aglit.app') return; } catch { return; }
  const safe = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, typeof value === 'string' ? value.replace(/https?:\/\/[^\s"'<>]+/gi, '[URL]')
    .replace(/Bearer\s+[^\s"'<>]+/gi, 'Bearer [redacted]')
    .replace(/[^\s"'@]+@[^\s"'@]+\.[^\s"'@]+/g, '[email]')
    .replace(/[A-Za-z0-9_+\/=-]{24,}/g, '[redacted]').slice(0, 1600) : value]));
  const message = JSON.stringify({ stage, ...safe }).slice(0, 2000);
  void fetch('https://metro.aglit.app/__aglit_dev_startup_error', { method: 'POST', credentials: 'omit',
    headers: { 'content-type': 'application/json', origin: 'https://metro.aglit.app' },
    body: JSON.stringify({ kind: 'probe', file: `voice/native/${launch}`, message }),
  }).catch(() => {});
}
