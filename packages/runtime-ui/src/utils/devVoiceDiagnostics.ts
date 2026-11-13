// Private source development only. Never send speech, SDP, chat IDs or credentials.
const launch = Math.random().toString(36).slice(2, 10);
let remaining = 80;
export function reportDevVoice(stage: string, fields: Record<string, string | number | boolean | null> = {}) {
  if (typeof window === 'undefined' || !['console.aglit.app', 'dev.aglit.ai', 'console.dev.aglit.ai'].includes(window.location.hostname) || remaining-- <= 0) return;
  const safe = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, typeof value === 'string' ? value.replace(/https?:\/\/[^\s"'<>]+/gi, '[URL]')
    .replace(/Bearer\s+[^\s"'<>]+/gi, 'Bearer [redacted]')
    .replace(/[^\s"'@]+@[^\s"'@]+\.[^\s"'@]+/g, '[email]')
    .replace(/[A-Za-z0-9_+\/=-]{24,}/g, '[redacted]').slice(0, 1600) : value]));
  const message = JSON.stringify({ stage, ...safe }).slice(0, 2000);
  console.info('[Voice diagnostics]', message);
  // Retain this page's bounded, sanitized stages when the gateway log window expires.
  // The existing 80-event cap above also bounds these performance entries.
  try { window.performance.mark('aglit-dev-voice', { detail: JSON.parse(message) }); }
  catch { /* Diagnostics must not affect voice startup. */ }
  void fetch('/__aglit_dev_startup_error', { method: 'POST', credentials: 'omit',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'probe', file: `voice/web/${launch}`, message }),
    keepalive: true,
  }).catch(() => {});
}
