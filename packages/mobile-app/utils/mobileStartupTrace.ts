import * as Application from 'expo-application';
import { NativeModules, Platform } from 'react-native';
import { MOBILE_PINNED_APP_ORIGIN } from '../config/mobileAppIdentity';
import { TRUSTED_MOBILE_WEB_ORIGIN } from '../config/mobileWebViewSecurity';
import { guardMobileWebViewScript } from './mobileWebViewSecurity';

// The signed private Dev client can adopt Metro JavaScript built with dev=false.
const devOrigin = Platform.OS === 'ios' ? MOBILE_PINNED_APP_ORIGIN : null;
const stagingLogger = Platform.OS === 'ios' && Application.applicationId === 'ai.aglit.mobile.staging' &&
  typeof NativeModules.PushNotificationEnvironmentModule?.recordMobileStartupTiming === 'function'
  ? NativeModules.PushNotificationEnvironmentModule : null;
// TestFlight records bounded local marks through iOS unified logging.
const origin = devOrigin ?? (stagingLogger ? TRUSTED_MOBILE_WEB_ORIGIN : null);
export const mobileStartupTraceEnabled = origin !== null;
const launch = devOrigin ? Math.random().toString(36).slice(2).padEnd(12, '0') : '';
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
  requestMs?: number;
  headersMs?: number;
  responseMs?: number;
  gatewayMs?: number;
  gatewayAuthMs?: number;
  upstreamMs?: number;
  desktopMs?: number;
};

const stagingResourceMetrics = [
  'requestMs', 'headersMs', 'responseMs', 'gatewayMs', 'gatewayAuthMs', 'upstreamMs', 'desktopMs',
] as const;

const pending: TraceEvent[] = [];
let sequence = 0;
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let sending = false;
let usable = false;
const elapsed = () => Math.round(performance.now() - started);

function scheduleFlush(delayMs: number) {
  if (!devOrigin || sending || flushTimer !== undefined) return;
  flushTimer = setTimeout(() => {
    flushTimer = undefined;
    void flush();
  }, delayMs);
}

async function flush() {
  if (!devOrigin || !pending.length) return;
  sending = true;
  const batch = pending.slice(0, 10);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`${devOrigin}/__aglit_dev_startup_error`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json', Origin: devOrigin },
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
  const entry = { ...fields, stage, atMs: elapsed(), sequence: ++sequence };
  if (devOrigin) pending.push(entry);
  if (stagingLogger) {
    const { atMs, phaseMs, webMs, ttfbMs, htmlMs, status, code, handoff } = entry;
    try {
      const metrics = {
        atMs, phaseMs, webMs, ttfbMs, htmlMs, status, code,
        requestMs: entry.requestMs, headersMs: entry.headersMs, responseMs: entry.responseMs,
        gatewayMs: entry.gatewayMs, gatewayAuthMs: entry.gatewayAuthMs,
        upstreamMs: entry.upstreamMs, desktopMs: entry.desktopMs, generation: entry.generation,
        handoff: handoff === undefined ? undefined : Number(handoff),
      };
      stagingLogger.recordMobileStartupTiming(stage, Object.fromEntries(
        Object.entries(metrics).filter(([, value]) => typeof value === 'number')
      ));
    } catch { /* Instrumentation must not interrupt startup. */ }
  }
  const becameUsable = stage === 'first-usable-screen' || stage === 'saved-chat-composer-mounted';
  if (becameUsable) usable = true;
  scheduleFlush(becameUsable ? 0 : 4000);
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
  for (const key of ['documentStartedAt', 'phaseMs', 'ttfbMs', 'htmlMs', 'status', 'assets', 'bytes',
    'slowestAssetMs', 'assetWaitMs', 'assetBodyMs', ...stagingResourceMetrics] as const) {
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
  // Staging device logs contain route categories and timings only.
  if (${Boolean(stagingLogger)} && typeof PerformanceObserver !== 'undefined') {
    try {
      var observedReads = 0;
      var observedForegroundReads = 0;
      var deviceSessionRoute = new RegExp('^/remote-access/(?:(?:public|user)/)?api/auth(?:/session)?$');
      var chatReadRoute = new RegExp('^/remote-access/(?:(?:public|user)/)?api/chats/([^/]+)$');
      var savedChatId = new URL(location.href).searchParams.get('sessionId');
      var resourceObserver = new PerformanceObserver(function(list) {
        for (var entry of list.getEntries()) {
          var url = new URL(entry.name, location.href);
          if (url.origin !== location.origin) continue;
          var path = url.pathname;
          var chat = chatReadRoute.exec(path);
          var activeChatId = savedChatId || new URL(location.href).searchParams.get('sessionId');
          var foreground = !!(chat && activeChatId && chat[1] === encodeURIComponent(activeChatId));
          var stage = foreground ? 'web-foreground-chat-read' : path === '/api/users/me' ? 'web-account-read' :
            path === '/api/users/me/devices' ? 'web-device-roster' :
            path === '/auth/session/sync' ? 'web-account-handoff' :
            path === '/auth/native/browser-session' ? 'web-browser-session' :
            deviceSessionRoute.test(path) ? 'web-device-session' :
            chat ? 'web-chat-read' : null;
          // Keep the foreground chat measurable even if the hidden dock uses
          // the entire background sample budget.
          if (!stage || (foreground ? observedForegroundReads >= 6 : observedReads >= 18)) continue;
          if (foreground) ++observedForegroundReads;
          else ++observedReads;
          var timing = Object.create(null);
          for (var item of entry.serverTiming || []) {
            timing[item.name] = item.duration;
          }
          var hasGatewayBreakdown = ['worker_scope', 'worker_route', 'worker_response']
            .every(function(name) { return Number.isFinite(timing[name]); });
          mark(stage, {
            phaseMs: Math.round(entry.duration), status: entry.responseStatus || undefined,
            requestMs: Math.round(entry.requestStart || entry.startTime),
            headersMs: entry.responseStart ? Math.round(entry.responseStart) : undefined,
            responseMs: Math.round(entry.responseEnd),
            gatewayMs: hasGatewayBreakdown ?
              Math.round(timing.worker_scope + timing.worker_route + timing.worker_response) : undefined,
            gatewayAuthMs: Number.isFinite(timing.worker_account_auth) ? Math.round(timing.worker_account_auth) : undefined,
            upstreamMs: Number.isFinite(timing.worker_device_headers) ? Math.round(timing.worker_device_headers) : undefined,
            desktopMs: Number.isFinite(timing.desktop_chat) ? Math.round(timing.desktop_chat) : undefined
          });
        }
      });
      resourceObserver.observe({ type: 'resource', buffered: true });
      setTimeout(function() { resourceObserver.disconnect(); }, 60000);
    } catch (_) {}
  }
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
