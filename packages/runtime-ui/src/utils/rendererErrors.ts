import { isHostedEnvironmentAppHostname, isProductionAppHostname } from '@aglit-ai/types';
import { isElectronDesktopContext } from '../config/electron-desktop-context';

type ErrorKind = 'uncaught_exception' | 'unhandled_rejection' | 'render_error';

const errorNames = new Set(['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError']);
const fingerprints = new Set<string>();

function frame(location: string, line: string, column: string): string | undefined {
  try {
    const url = new URL(location);
    const localFile = url.protocol === 'file:' && window.location.protocol === 'file:';
    if (!localFile && url.origin !== window.location.origin) return;
    const asset = /\/assets\/([\w-]{1,96}\.m?js)$/.exec(url.pathname)?.[1];
    if (asset && /^\d{1,8}$/.test(line) && /^\d{1,8}$/.test(column)) return asset + ':' + line + ':' + column;
  } catch {
    // Some browsers omit the script URL for an error from another origin.
  }
}

function destination(): 'desktop' | 'web' | undefined {
  if (import.meta.env.VITE_AGLIT_CLIENT_LOG_LEVEL === 'off') return;
  if (isElectronDesktopContext()) return 'desktop';
  const { protocol, hostname } = window.location;
  if (protocol === 'https:' && (isProductionAppHostname(hostname) || isHostedEnvironmentAppHostname(hostname))) {
    return 'web';
  }
}

/** Browsers report a ResizeObserver delivery deferred by one frame as a window error. Nothing failed. */
export function isResizeObserverNotice(message: unknown): boolean {
  return typeof message === 'string' && message.startsWith('ResizeObserver loop');
}

// Keep only bounded locations in app bundles. Error messages and stack headers
// may include user content, credentials, URLs, or local paths.
function errorFrames(error: unknown, limit: number): string[] {
  const frames: string[] = [];
  const stack = error instanceof Error ? error.stack?.slice(0, 4096) ?? '' : '';
  for (const match of stack.matchAll(/((?:https?:\/\/|file:\/\/)[^\s()]+):(\d+):(\d+)/g)) {
    const location = frame(match[1], match[2], match[3]);
    if (location && frames.length < limit) frames.push(location);
  }
  return frames;
}

/**
 * Where the app called into the code that threw. A library such as React throws
 * from its own bundle, so its leading frames say nothing about the caller.
 */
export function rendererErrorCallSite(error: unknown): string | undefined {
  const frames = errorFrames(error, 40);
  if (!frames.length) return;
  const file = (location: string) => location.slice(0, location.indexOf(':'));
  const caller = frames.findIndex(location => file(location) !== file(frames[0]));
  return frames.slice(Math.max(caller, 0), Math.max(caller, 0) + 4).join(' < ').slice(0, 100);
}

export function reportRendererError(kind: ErrorKind, error: unknown, fallbackFrame?: string): void {
  const target = destination();
  if (!target || fingerprints.size >= 20) return;
  const exception = error instanceof Error ? error : undefined;
  if (exception?.name === 'AbortError') return;
  const frames = errorFrames(error, 8);
  if (!frames.length && fallbackFrame) frames.push(fallbackFrame);
  if (!frames.length) return;

  const name = exception && errorNames.has(exception.name) ? exception.name : 'Error';
  const stack = frames.join('\n');
  const fingerprint = [kind, name, frames[0]].join('/');
  if (fingerprints.has(fingerprint)) return;
  fingerprints.add(fingerprint);

  if (target === 'desktop') {
    void import('electron-log/renderer').then(({ default: log }) => {
      log.error('[Desktop renderer] ' + kind, { error_type: name, stack });
    }).catch(() => {});
    return;
  }

  void fetch('/api/users/telemetry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'omit',
    cache: 'no-store',
    keepalive: true,
    body: JSON.stringify({ source: 'console-web', logs: [{
      level: 'error',
      message: 'Console renderer ' + kind,
      tags: ['event:' + kind],
      attributes: { error_type: name, stack },
    }] }),
  }).catch(() => {});
}

export function installRendererErrorLogging(): void {
  if (!destination()) return;
  window.addEventListener('error', event => {
    reportRendererError('uncaught_exception', event.error, frame(event.filename, String(event.lineno), String(event.colno)));
  });
  window.addEventListener('unhandledrejection', event => {
    reportRendererError('unhandled_rejection', event.reason);
  });
}
