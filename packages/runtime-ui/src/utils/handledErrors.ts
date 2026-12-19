import analyticsService from '../analytics';

// Errors the Console catches and shows (toasts, model picker, desktop stream) never reach
// window.onerror, so app_unhandled_error missed them. Report them the same way, without
// ids, emails or tokens, so Google Analytics shows what people actually hit.
const recent = new Map<string, number>();

export function redactErrorMessage(message: string): string {
  return message
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[id]')
    .replace(/\b[0-9a-f]{16,}\b/gi, '[id]')
    .replace(/(token|key|secret|code)=[^\s&]+/gi, '$1=[redacted]')
    .trim()
    .slice(0, 240);
}

export function reportHandledError(surface: string, message: unknown, extra: Record<string, string | number | boolean | undefined> = {}) {
  try {
    const text = redactErrorMessage(message instanceof Error ? message.message : String(message ?? ''));
    if (!text) return;
    // A background failure must not suppress the same error when the user opens the menu.
    const signature = JSON.stringify([surface, extra.catalog_stage, extra.picker_state, text]);
    const now = Date.now();
    if ((recent.get(signature) ?? 0) > now - 60_000) return;
    recent.set(signature, now);
    if (recent.size > 200) recent.delete(recent.keys().next().value as string);
    analyticsService.trackEvent('app_handled_error', { surface, message: text, ...extra });
  } catch {
    // Reporting must never break the screen that shows the error.
  }
}
