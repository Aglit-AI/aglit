/**
 * Server-side product funnel events for Google Analytics (Measurement Protocol).
 *
 * The CLI installer makes no network calls of its own, so the steps after the
 * website (account created, computer signed in, computer registered) are counted
 * here, on requests the product already makes. Each event uses a fresh random
 * client id and carries only fixed categories: no email, user, device or IP.
 * Sends only from Production, and only when both settings are present.
 */
export interface GoogleAnalyticsEventsEnv {
  ENVIRONMENT?: string;
  GA_MEASUREMENT_ID?: string;
  GA_MEASUREMENT_PROTOCOL_SECRET?: string;
}

export type ServerFunnelEvent = 'sign_up' | 'computer_signed_in' | 'computer_registered' | 'setup_email';
type FunnelParams = Record<string, string | boolean>;

// Who ran `aglit init` on a newly registered computer, so installs that came from
// LLM recommendations can be counted. Desktop sends these as X-Aglit-Setup-Agent and
// X-Aglit-Install-Source; anything outside the lists is reported as 'unknown', as are
// clients that predate the headers.
const SETUP_AGENTS = new Set(['claude-code', 'codex', 'gemini-cli', 'cursor', 'grok', 'other-agent', 'none']);
const INSTALL_SOURCES = new Set(['claude-plugin', 'codex-plugin', 'gemini-extension', 'grok-plugin', 'skills-sh', 'website', 'none']);

export function setupSourceParams(headers: { get(name: string): string | null }): { setup_agent: string; install_source: string } {
  const agent = headers.get('x-aglit-setup-agent')?.trim().toLowerCase() ?? '';
  const source = headers.get('x-aglit-install-source')?.trim().toLowerCase() ?? '';
  return {
    setup_agent: SETUP_AGENTS.has(agent) ? agent : 'unknown',
    install_source: INSTALL_SOURCES.has(source) ? source : 'unknown',
  };
}

// Where an account was created, from the request's user agent: a fixed category, never the
// agent string. The phone app's native requests carry CFNetwork (iOS) or okhttp (Android).
export function signUpClientParams(headers: { get(name: string): string | null }, onComputer: boolean): { client_os: string } {
  const agent = headers.get('user-agent') ?? '';
  return {
    client_os: onComputer ? 'computer'
      : /iPhone|iPad|iPod|CFNetwork/i.test(agent) ? 'ios'
      : /Android|okhttp/i.test(agent) ? 'android'
      : /Windows/i.test(agent) ? 'windows'
      : /Macintosh|Mac OS X/i.test(agent) ? 'mac'
      : 'other',
  };
}

interface FunnelContext {
  env: GoogleAnalyticsEventsEnv;
  executionCtx?: { waitUntil(promise: Promise<unknown>): void };
}

const executionContext = (c: FunnelContext) => {
  try {
    return c.executionCtx;
  } catch {
    return undefined; // Hono throws when no execution context exists.
  }
};

export function sendServerFunnelEvent(c: FunnelContext, name: ServerFunnelEvent, params: FunnelParams = {}): void {
  const env = c.env ?? {};
  const measurementId = env.GA_MEASUREMENT_ID?.trim();
  const secret = env.GA_MEASUREMENT_PROTOCOL_SECRET?.trim();
  if (env.ENVIRONMENT !== 'production' || !measurementId || !secret) return;
  const url = 'https://www.google-analytics.com/mp/collect?measurement_id=' + encodeURIComponent(measurementId) +
    '&api_secret=' + encodeURIComponent(secret);
  const clientId = `${crypto.getRandomValues(new Uint32Array(1))[0]}.${Math.floor(Date.now() / 1000)}`;
  const send = fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      non_personalized_ads: true,
      events: [{ name, params: { ...params, source: 'server', engagement_time_msec: 1 } }],
    }),
  }).then(response => {
    if (!response.ok) console.warn('[GoogleAnalytics] Funnel event rejected', { event: name, status: response.status });
  }).catch(error => {
    console.warn('[GoogleAnalytics] Funnel event failed', { event: name, reason: error instanceof Error ? error.message : String(error) });
  });
  const ctx = executionContext(c);
  if (ctx) ctx.waitUntil(send);
  else void send;
}
