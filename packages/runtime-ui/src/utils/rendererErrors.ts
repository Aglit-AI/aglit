import analyticsService from '../analytics';
import { isElectronDesktopContext } from '../config/electron-desktop-context';
import { redactErrorMessage } from './handledErrors';

type ErrorKind = 'uncaught_exception' | 'unhandled_rejection' | 'render_error';

const errorNames = new Set(['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError']);
const fingerprints = new Set<string>();
const renderErrorSignatures = new Set<string>();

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

// Browser errors reach Google Analytics through the app's analytics service;
// only the desktop app also writes them to its local log.
function destination(): 'desktop' | undefined {
  if (import.meta.env.VITE_AGLIT_CLIENT_LOG_LEVEL === 'off') return;
  if (isElectronDesktopContext()) return 'desktop';
}

/** Browsers report a ResizeObserver delivery deferred by one frame as a window error. Nothing failed. */
export function isResizeObserverNotice(message: unknown): boolean {
  return typeof message === 'string' && message.startsWith('ResizeObserver loop');
}

// Keep only bounded locations in app bundles. Error messages and stack headers
// may include user content, credentials, URLs, or local paths.
function stackFrames(stack: string, limit: number): string[] {
  const frames: string[] = [];
  for (const match of stack.slice(0, 4096).matchAll(/((?:https?:\/\/|file:\/\/)[^\s()]+):(\d+):(\d+)/g)) {
    const location = frame(match[1], match[2], match[3]);
    if (location && frames.length < limit) frames.push(location);
  }
  return frames;
}

function errorFrames(error: unknown, limit: number): string[] {
  return stackFrames(error instanceof Error ? error.stack ?? '' : '', limit);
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

  void import('electron-log/renderer').then(({ default: log }) => {
    log.error('[Desktop renderer] ' + kind, { error_type: name, stack });
  }).catch(() => {});
}

/**
 * A render error from React's root hooks. The JavaScript stack of a commit-phase
 * error holds only React frames, so the component stack is what names the caller.
 * Supplying onUncaughtError replaces React's own window 'error' report, so this
 * sends the analytics event that the window handler would have sent.
 */
export function reportRenderError(error: unknown, componentStack: string | undefined, caughtByBoundary: boolean): void {
  reportRendererError('render_error', error);
  console.error(error, componentStack);
  try {
    const message = redactErrorMessage(error instanceof Error ? error.message : String(error ?? '')) || 'Unknown render error';
    const component_stack = stackFrames(componentStack ?? '', 4).join(' < ').slice(0, 100) || undefined;
    const signature = message + '/' + component_stack;
    if (renderErrorSignatures.has(signature) || renderErrorSignatures.size >= 20) return;
    renderErrorSignatures.add(signature);
    analyticsService.trackEvent('app_unhandled_error', {
      message,
      call_site: rendererErrorCallSite(error),
      component_stack,
      caught_by_boundary: caughtByBoundary,
    });
  } catch {
    // Reporting must never break error handling.
  }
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
