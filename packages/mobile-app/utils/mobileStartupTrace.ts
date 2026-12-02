import { Platform } from 'react-native';
import { MOBILE_PINNED_APP_ORIGIN } from '../config/mobileAppIdentity';
import { guardMobileWebViewScript } from './mobileWebViewSecurity';

// The signed private Dev client can adopt Metro JavaScript built with dev=false.
const origin = Platform.OS === 'ios' ? MOBILE_PINNED_APP_ORIGIN : null;
const launch = origin ? Math.random().toString(36).slice(2).padEnd(12, '0') : '';
const startedAt = Date.now();
const started = performance.now();
const timeoutMs = 180_000;
const maxEvents = 72;

type TraceEvent = {
  stage: string;
  atMs: number;
  sequence: number;
  generation?: number;
  document?: string;
  webMs?: number;
  documentStartedAt?: number;
  phaseMs?: number;
  ttfbMs?: number;
  htmlMs?: number;
  assets?: number;
  bytes?: number;
  slowestAssetMs?: number;
  assetWaitMs?: number;
  assetBodyMs?: number;
  code?: number;
  status?: number;
  handoff?: boolean;
  reload?: boolean;
};

const pending: TraceEvent[] = [];
let sequence = 0;
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let sending = false;
let usable = false;
const elapsed = () => Math.round(performance.now() - started);

function scheduleFlush(delayMs: number) {
  if (!origin || sending || flushTimer !== undefined) return;
  flushTimer = setTimeout(() => {
    flushTimer = undefined;
    void flush();
  }, delayMs);
}

async function flush() {
  if (!origin || !pending.length) return;
  sending = true;
  const batch = pending.slice(0, 10);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${origin}/__aglit_dev_startup_error`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ kind: 'mobile-startup-trace', source: 'native', launch, startedAt, events: batch }),
      signal: controller.signal,
    });
    if (response.ok) pending.splice(0, batch.length);
  } catch {
    // Keep the same sequence numbers when retrying a lost acknowledgement.
  } finally {
    clearTimeout(timeout);
    sending = false;
    if (pending.length && elapsed() < timeoutMs + 20_000) scheduleFlush(4000);
  }
}

export function markMobileStartup(stage: string, fields: Omit<TraceEvent, 'stage' | 'atMs' | 'sequence'> = {}) {
  if (!origin || sequence >= maxEvents || elapsed() >= timeoutMs + 2000) return;
  pending.push({ ...fields, stage, atMs: elapsed(), sequence: ++sequence });
  if (stage === 'first-usable-screen') usable = true;
  scheduleFlush(stage === 'first-usable-screen' ? 0 : 4000);
}

export function receiveMobileStartupMark(value: unknown, generation: number) {
  if (!origin || !value || typeof value !== 'object') return;
  const { stage, document, webMs } = value as Partial<TraceEvent>;
  if (typeof stage !== 'string' || !/^[a-z][a-z0-9-]{1,63}$/.test(stage) ||
      typeof document !== 'string' || !/^[a-z0-9]{8,16}$/.test(document) ||
      typeof webMs !== 'number' || !Number.isFinite(webMs)) return;
  const fields = value as Partial<TraceEvent>;
  const event: Omit<TraceEvent, 'stage' | 'atMs' | 'sequence'> = {
    document, webMs: Math.round(webMs), generation, reload: fields.reload === true,
  };
  for (const key of ['documentStartedAt', 'phaseMs', 'ttfbMs', 'htmlMs', 'assets', 'bytes',
    'slowestAssetMs', 'assetWaitMs', 'assetBodyMs'] as const) {
    const metric = fields[key];
    if (typeof metric === 'number' && Number.isSafeInteger(metric) && metric >= 0) event[key] = metric;
  }
  markMobileStartup(stage, event);
}

// Runs at document start, before Vite can resolve the first module. The same
// script is safe to reapply after native session-handoff redirects.
export const mobileStartupTraceScript = origin ? guardMobileWebViewScript(`
  if (window.__AGLIT_MOBILE_STARTUP_MARK__) return;
  var documentId = Math.random().toString(36).slice(2).padEnd(12, '0');
  var mark = window.__AGLIT_MOBILE_STARTUP_MARK__ = function(stage, fields) {
    try {
      var nav = performance.getEntriesByType('navigation')[0];
      window.ReactNativeWebView.postMessage(JSON.stringify({
        type: 'aglit:mobile-startup-mark',
        mark: Object.assign({}, fields, {
          stage: stage, document: documentId, webMs: Math.round(performance.now()),
          documentStartedAt: Math.round(performance.timeOrigin),
          ttfbMs: Math.round(nav && nav.responseStart || 0),
          htmlMs: Math.round(nav && nav.responseEnd || 0), reload: !!(nav && nav.type === 'reload')
        })
      }));
    } catch (_) {}
  };
  mark('document-script');
  document.addEventListener('DOMContentLoaded', function() { mark('dom-content-loaded'); }, { once: true });
  window.addEventListener('pagehide', function() { mark('page-hide'); }, { once: true });
`, origin) : '';

if (origin) {
  markMobileStartup('native-js-entry');
  for (const delay of [15_000, 30_000, 60_000, 90_000, 120_000, 150_000, timeoutMs]) {
    setTimeout(() => {
      if (!usable) markMobileStartup(delay === timeoutMs ? 'startup-deadline' : 'still-loading');
    }, delay);
  }
}
