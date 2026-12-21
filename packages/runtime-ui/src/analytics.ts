/* eslint-disable max-lines */
/**
 * Custom Analytics Service for Electron App
 * Tracks page views and user interactions for desktop/mobile renderer surfaces.
 */

import { analyticsPage } from '../../shared-ui/src/utils/analyticsPage';

const DEFAULT_GA_MEASUREMENT_ID = 'G-9BD7CF7579';
const GA_SCRIPT_ID = 'aglit-ga-script';
const MOBILE_ANALYTICS_PLATFORMS = new Set(['ios', 'android']);
const ANALYTICS_FORWARD_EVENT = 'aglit-analytics-event';
const DESKTOP_ANALYTICS_BASE_URL = 'https://desktop.aglit.ai';
const UNKNOWN_TELEMETRY_VALUE = 'unknown';
/** Same key the website cookie banner writes, so one choice covers the Console on that origin. */
const ANALYTICS_CONSENT_STORAGE_KEY = 'aglit_analytics_consent';
/** Values that are code-defined or random pseudonymous ids; every other string is redacted. */
const GA4_UNREDACTED_KEYS = new Set([
  'analytics_platform', 'analytics_surface', 'desktop_app_version_id', 'send_to',
  'page_title', 'page_path', 'page_location', 'page_referrer', 'route',
  'employee_id', 'session_id', 'chat_session_id', 'tool_execution_id',
  // Fixed enums from operationsTiming's app_latency event.
  'aglit_environment', 'latency_operation', 'latency_feature', 'latency_variant', 'latency_outcome',
]);

type AnalyticsConsent = 'granted' | 'denied' | 'pending';

const readStoredConsent = (): AnalyticsConsent => {
  try {
    const value = window.localStorage?.getItem(ANALYTICS_CONSENT_STORAGE_KEY);
    return value === 'granted' || value === 'denied' ? value : 'pending';
  } catch {
    return 'pending';
  }
};

/** Global Privacy Control or Do Not Track: treated as a refusal everywhere, with no prompt. */
export const browserPrivacySignalOptOut = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean; msDoNotTrack?: string };
  const win = typeof window === 'undefined' ? undefined : (window as Window & { doNotTrack?: string });
  return nav.globalPrivacyControl === true ||
    [nav.doNotTrack, nav.msDoNotTrack, win?.doNotTrack].some(value => value === '1' || value === 'yes');
};

const isAnalyticsDebugLoggingEnabled = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    return window.localStorage?.getItem('aglit-debug-analytics') === '1';
  } catch {
    return false;
  }
};

type AnalyticsPlatform = 'web' | 'ios' | 'android';

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    __AGLIT_MOBILE_CLIENT__?: boolean;
    __AGLIT_MOBILE_PLATFORM__?: string;
    __AGLIT_ANALYTICS_PLATFORM__?: string;
    __AGLIT_ANALYTICS_MEASUREMENT_ID__?: string;
    __AGLIT_ANALYTICS_MEASUREMENT_IDS__?: Partial<Record<AnalyticsPlatform, string>>;
    __AGLIT_ANALYTICS_FORWARD_ONLY__?: boolean;
    __AGLIT_DISABLE_GOOGLE_ANALYTICS__?: boolean | string;
    __AGLIT_DISABLE_CLOUDFLARE_ANALYTICS__?: boolean | string;
    aglit_location?: {
      href: string;
      origin: string;
      hostname: string;
      pathname: string;
      search: string;
      hash: string;
    };
  }
}

interface AnalyticsEvent {
  page: string;
  title?: string;
  referrer?: string;
  timestamp: number;
  userAgent: string;
}

type AnalyticsPayload = Record<string, any>;

/** Replace identifying fields in string parameters; the rest of the text is kept. */
function redactProviderErrorText(text: string | undefined): string {
  if (!text) return '';
  return text
    .replace(/https?:\/\/[^\s"'<>)]+/g, '<url>')
    .replace(/[^\s"'<>()]+@[^\s"'<>()]+/g, '<email>')
    .replace(/\bon\s+("[^"]*"|\u201c[^\u201d]*\u201d)/g, 'on <name>')
    .replace(/\[local:[^\]]*\]/g, '<connection>')
    .replace(/(^|[\s"'(=])(?:~|[A-Za-z]:)?[\\/][^\n"',;:)]*/g, '$1<path>')
    .replace(/\b[0-9a-f]{8,}(?:-[0-9a-f]+)*\b/gi, '<id>')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Codes such as rate_limit_exceeded or ECONNRESET; anything looser is dropped. */
function strictErrorCode(code: string | undefined): string | undefined {
  const value = code?.trim();
  return value && /^[A-Za-z0-9_.:-]{1,60}$/.test(value) && !/\d{5,}/.test(value) ? value : undefined;
}

/**
 * Preserve the existing error categories independently of the diagnostic message.
 */
export function analyticsErrorClass(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const t = text.toLowerCase();
  if (/quota|insufficient|billing|credit/.test(t)) return 'quota';
  if (/rate.?limit|too many requests|\b429\b/.test(t)) return 'rate_limit';
  if (/timed? ?out|timeout|deadline/.test(t)) return 'timeout';
  if (/unauthori[sz]ed|unauthenticated|sign.?in|log.?in|token|\b401\b|credential/.test(t)) return 'auth';
  if (/forbidden|permission|denied|not allowed|\b403\b/.test(t)) return 'permission';
  if (/not found|\b404\b|enoent|no such/.test(t)) return 'not_found';
  if (/cancel|abort|interrupt/.test(t)) return 'cancelled';
  if (/network|econn|enotfound|socket|fetch failed|offline|dns/.test(t)) return 'network';
  if (/invalid|malformed|bad request|\b400\b|validation|schema/.test(t)) return 'invalid_request';
  if (/overload|unavailable|internal|\b5\d\d\b/.test(t)) return 'server';
  return 'other';
}

class AnalyticsService {
  private baseUrl = DESKTOP_ANALYTICS_BASE_URL;
  private isEnabled = true;
  private isGoogleAnalyticsEnabled = true;
  private isCloudflareAnalyticsEnabled = true;
  private gtagJsInitialized = false;
  private configuredPages = new Map<string, string>();
  private page = analyticsPage(typeof window === 'undefined' ? '/' : window.location.pathname);
  private readonly isDev = Boolean(import.meta.env?.DEV);
  private readonly gaSessionId = Math.floor(Date.now() / 1000);
  private desktopAppVersionId = UNKNOWN_TELEMETRY_VALUE;
  private desktopAppVersionLookupStarted = false;

  constructor() {
    this.init();
  }

  private init() {
    this.isEnabled = this.shouldEnable();
    this.isGoogleAnalyticsEnabled = this.shouldEnableGoogleAnalytics();
    this.isCloudflareAnalyticsEnabled = this.shouldEnableCloudflareAnalytics();
    this.ensureDesktopAppVersion();
    this.setupCustomLocation();
    if (this.isGoogleAnalyticsEnabled) {
      this.resetInvalidGaSessionState();
    }
    if (this.isEnabled && this.isGoogleAnalyticsEnabled) {
      if (this.isPrivacyAllowed()) this.ensureGtag();
    }
  }

  private shouldEnable() {
    if (typeof window === 'undefined') {
      return false;
    }
    return true;
  }

  // Check every send. The signed-in product (Console host, desktop and phone apps) always
  // reports usage; the public website only reports after its cookie banner records consent.
  private isPrivacyAllowed(): boolean {
    if (typeof window === 'undefined') return false;
    if (this.isConsoleSurface()) return true;
    return !browserPrivacySignalOptOut() && readStoredConsent() === 'granted';
  }

  private isConsoleSurface(): boolean {
    if (this.resolveAnalyticsSurface() !== 'web_app') return true;
    try {
      return /^console\./i.test(window.location.hostname);
    } catch {
      return false;
    }
  }

  private shouldEnableGoogleAnalytics() {
    if (typeof window === 'undefined') {
      return false;
    }

    // Disable GA in local desktop dev.
    if (this.isDev) {
      return false;
    }

    if (this.isAnalyticsDisabledByFlag(window.__AGLIT_DISABLE_GOOGLE_ANALYTICS__)) {
      return false;
    }

    return true;
  }

  private shouldEnableCloudflareAnalytics() {
    if (typeof window === 'undefined') {
      return false;
    }

    // Disable Cloudflare analytics in local desktop dev.
    if (this.isDev) {
      return false;
    }

    if (this.isAnalyticsDisabledByFlag(window.__AGLIT_DISABLE_CLOUDFLARE_ANALYTICS__)) {
      return false;
    }

    return true;
  }

  private isAnalyticsDisabledByFlag(disableFlag: boolean | string | undefined): boolean {
    if (disableFlag === true) {
      return true;
    }
    if (typeof disableFlag === 'string') {
      const normalized = disableFlag.trim().toLowerCase();
      return (
        normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on'
      );
    }
    return false;
  }

  private shouldForwardOnly(): boolean {
    if (typeof window === 'undefined') {
      return false;
    }
    return window.__AGLIT_ANALYTICS_FORWARD_ONLY__ === true;
  }

  private normalizeTelemetryValue(
    value: unknown,
    fallback = UNKNOWN_TELEMETRY_VALUE,
    maxLength = 80
  ): string {
    if (typeof value === 'string') {
      const normalized = value.trim();
      return normalized.length > 0 ? normalized.slice(0, maxLength) : fallback;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value).slice(0, maxLength);
    }
    return fallback;
  }

  private addOsDimensions(payload: AnalyticsPayload, platform: AnalyticsPlatform): void {
    // Event callers cannot supply their own values, even when analytics defaults to opt-out.
    delete payload.desktop_os;
    delete payload.os_family;
    delete payload.os_major;
    if (!this.isPrivacyAllowed()) return;

    payload.os_major = UNKNOWN_TELEMETRY_VALUE;
    if (platform === 'ios' || platform === 'android') {
      payload.os_family = platform;
      return;
    }

    // The browser build only declares invoke. Desktop OS details are optional
    // capabilities of the main-frame preload, including for older clients.
    const bridge = (window as Window & {
      electronAPI?: {
        platform?: unknown;
        getOsReleaseFamily?: () => { major: unknown; nt10BuildFamily?: unknown } | null;
      };
    }).electronAPI;
    const os = bridge?.platform;
    if (os === 'darwin' || os === 'win32' || os === 'linux') {
      payload.desktop_os = os;
      payload.os_family = os === 'darwin' ? 'macos' : os === 'win32' ? 'windows' : 'linux';
      if (os === 'linux') return; // The kernel release is not a distribution version.
      try {
        const release = bridge?.getOsReleaseFamily?.();
        const major = release?.major;
        if (typeof major !== 'number' || !Number.isInteger(major) || major < 1 || major > 99) return;
        payload.os_major = os === 'win32' ? 'nt_' + major : 'mac_' + major;
        if (os === 'win32' && major === 10) {
          // This is a build family, not a marketing edition. Server releases can overlap.
          if (release?.nt10BuildFamily === '22000_plus') payload.os_major = 'nt_10_22000_plus';
          else if (release?.nt10BuildFamily === 'pre_22000') payload.os_major = 'nt_10_pre_22000';
        }
      } catch {
        // Older or unavailable native bridges leave the version unknown.
      }
      return;
    }

    // Browser versions can be frozen or reduced. Use only a coarse family.
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
    const hint = nav.userAgentData?.platform || nav.userAgent || nav.platform || '';
    if (/android/i.test(hint)) payload.os_family = 'android';
    else if (/iphone|ipad|ipod|\bios\b/i.test(hint)) payload.os_family = 'ios';
    else if (/cros|chrome os/i.test(hint)) payload.os_family = 'chromeos';
    else if (/windows|win32|win64/i.test(hint)) payload.os_family = 'windows';
    else if (/mac/i.test(hint)) payload.os_family = 'macos';
    else if (/linux/i.test(hint)) payload.os_family = 'linux';
    else payload.os_family = UNKNOWN_TELEMETRY_VALUE;
  }

  private ensureDesktopAppVersion() {
    if (typeof window === 'undefined' || this.desktopAppVersionLookupStarted) {
      return;
    }

    const getAppVersion = (window as any).electronAPI?.getAppVersion;
    if (typeof getAppVersion !== 'function') {
      return;
    }

    this.desktopAppVersionLookupStarted = true;
    try {
      const appVersionResult = getAppVersion();
      if (appVersionResult && typeof (appVersionResult as Promise<unknown>).then === 'function') {
        void (appVersionResult as Promise<unknown>)
          .then(appVersion => {
            this.desktopAppVersionId = this.normalizeTelemetryValue(appVersion);
          })
          .catch(() => undefined);
        return;
      }
      this.desktopAppVersionId = this.normalizeTelemetryValue(appVersionResult);
    } catch {
      // Ignore and keep unknown fallback.
    }
  }

  private resolveAnalyticsPlatform(): AnalyticsPlatform {
    if (typeof window === 'undefined') {
      return 'web';
    }

    const explicitPlatform = window.__AGLIT_ANALYTICS_PLATFORM__;
    if (
      explicitPlatform === 'ios' ||
      explicitPlatform === 'android' ||
      explicitPlatform === 'web'
    ) {
      return explicitPlatform;
    }

    if (window.__AGLIT_MOBILE_CLIENT__) {
      const mobilePlatform = window.__AGLIT_MOBILE_PLATFORM__;
      if (mobilePlatform === 'ios' || mobilePlatform === 'android') {
        return mobilePlatform;
      }
      const ua = (navigator.userAgent || '').toLowerCase();
      if (ua.includes('android')) return 'android';
      if (ua.includes('iphone') || ua.includes('ipad') || ua.includes('ipod')) return 'ios';
    }

    return 'web';
  }

  private resolveAnalyticsSurface(): string {
    const platform = this.resolveAnalyticsPlatform();
    if (MOBILE_ANALYTICS_PLATFORMS.has(platform)) {
      return `mobile_${platform}`;
    }
    if (typeof window !== 'undefined' && Boolean((window as any).electronAPI)) {
      return 'desktop_app';
    }
    return 'web_app';
  }

  private resolveMeasurementId(): string {
    if (typeof window === 'undefined') {
      return DEFAULT_GA_MEASUREMENT_ID;
    }

    // Force desktop renderer surfaces onto the desktop GA stream.
    if (this.resolveAnalyticsSurface() === 'desktop_app') {
      return DEFAULT_GA_MEASUREMENT_ID;
    }

    const explicitMeasurementId = window.__AGLIT_ANALYTICS_MEASUREMENT_ID__;
    if (typeof explicitMeasurementId === 'string' && explicitMeasurementId.trim().length > 0) {
      return explicitMeasurementId.trim();
    }

    const platform = this.resolveAnalyticsPlatform();
    const ids = window.__AGLIT_ANALYTICS_MEASUREMENT_IDS__;
    const candidate = ids?.[platform];
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }

    const webCandidate = ids?.web;
    if (typeof webCandidate === 'string' && webCandidate.trim().length > 0) {
      return webCandidate.trim();
    }

    return DEFAULT_GA_MEASUREMENT_ID;
  }

  private ensureGtag() {
    if (!this.isEnabled || !this.isGoogleAnalyticsEnabled || !this.isPrivacyAllowed()) {
      return;
    }

    if (this.shouldForwardOnly()) {
      return;
    }

    const measurementId = this.resolveMeasurementId();
    if (!measurementId) {
      return;
    }

    window.dataLayer = window.dataLayer || [];
    window.gtag =
      window.gtag ||
      function gtag() {
        window.dataLayer!.push(arguments);
      };

    if (!this.gtagJsInitialized) {
      // Consent mode: everything starts denied. Analytics alone is granted because
      // isPrivacyAllowed already passed; advertising signals stay denied.
      window.gtag('consent', 'default', {
        analytics_storage: 'denied', ad_storage: 'denied',
        ad_user_data: 'denied', ad_personalization: 'denied',
      });
      window.gtag('consent', 'update', { analytics_storage: 'granted' });
    }

    const expectedScriptSrc = `https://www.googletagmanager.com/gtag/js?id=${measurementId}`;
    const existingScript = document.getElementById(GA_SCRIPT_ID) as HTMLScriptElement | null;
    if (existingScript && existingScript.src !== expectedScriptSrc) {
      existingScript.remove();
    }

    if (!document.getElementById(GA_SCRIPT_ID)) {
      const script = document.createElement('script');
      script.id = GA_SCRIPT_ID;
      script.async = true;
      script.src = expectedScriptSrc;
      if (this.isDev) {
        script.addEventListener('load', () => {
          console.info(`[analytics] gtag script loaded measurementId=${measurementId}`);
        });
        script.addEventListener('error', () => {
          console.error(
            `[analytics] failed to load gtag script measurementId=${measurementId} src=${script.src}`
          );
        });
      }
      document.head?.appendChild(script);
    }

    const previousPath = this.configuredPages.get(measurementId);
    if (previousPath === this.page.page_path) return;

    const baseConfig = {
      update: previousPath !== undefined,
      send_page_view: false,
      ...this.page,
      page_location: `${this.baseUrl}${this.page.page_path}`,
      page_referrer: this.baseUrl,
      // Force GA collection host root so downstream path composition stays valid
      // even if external tag settings previously pointed at a /g/collect path.
      transport_url: 'https://www.google-analytics.com',
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
    };

    if (!this.gtagJsInitialized) {
      window.gtag('js', new Date());
      this.gtagJsInitialized = true;
    }

    // Automatic events also need a safe title between explicit page views.
    window.gtag('config', measurementId, baseConfig);
    this.configuredPages.set(measurementId, this.page.page_path);
  }

  private setupCustomLocation() {
    let hostname = 'desktop.aglit.ai';
    try {
      hostname = new URL(this.baseUrl).hostname || hostname;
    } catch {
      // Keep default hostname when base URL parsing fails.
    }

    const customLocation = {
      href: `${this.baseUrl}${this.page.page_path}`,
      origin: this.baseUrl,
      hostname,
      pathname: this.page.page_path,
      search: '',
      hash: '',
    };

    Object.defineProperty(window, 'aglit_location', {
      value: customLocation,
      writable: true,
      configurable: true,
    });
  }

  /**
   * Track a page view with custom URL
   */
  trackPageView(route: string) {
    if (!this.isEnabled) return;

    this.page = analyticsPage(route);
    const event: AnalyticsEvent = {
      page: this.page.page_path,
      title: this.page.page_title,
      referrer: this.baseUrl,
      timestamp: Date.now(),
      userAgent: navigator.userAgent,
    };

    this.updateCustomLocation(event.page);
    this.sendToCloudflare(event);
    this.sendToGtag('page_view');

    if (isAnalyticsDebugLoggingEnabled()) {
      console.log('Analytics:', {
        type: 'pageview',
        url: `${this.baseUrl}${event.page}`,
        title: event.title,
      });
    }
  }

  private updateCustomLocation(route: string) {
    const aglit_location = window.aglit_location;
    if (aglit_location) {
      aglit_location.href = `${this.baseUrl}${route}`;
      aglit_location.pathname = route;
    }
  }

  private sendToCloudflare(event: AnalyticsEvent) {
    if (!this.isEnabled || !this.isCloudflareAnalyticsEnabled || !this.isPrivacyAllowed()) {
      return;
    }
    try {
      // Product navigation owns the document title; telemetry must not overwrite employee/settings branding.

      if (window.history && typeof window.history.pushState === 'function') {
        window.dispatchEvent(
          new PopStateEvent('popstate', {
            state: {
              url: `${this.baseUrl}${event.page}`,
              title: event.title,
              synthetic: true,
            },
          })
        );
      }
    } catch (error) {
      console.warn('Analytics tracking failed:', error);
    }
  }

  private sendToGtag(eventName: string, params?: Record<string, any>) {
    if (!this.isEnabled || !this.isGoogleAnalyticsEnabled || !this.isPrivacyAllowed()) {
      return;
    }
    this.ensureGtag();
    const measurementId = this.resolveMeasurementId();
    const sendToId = this.resolveSendToId(measurementId);
    const platform = this.resolveAnalyticsPlatform();
    const surface = this.resolveAnalyticsSurface();
    const payload = this.sanitizeForGa4(eventName, {
      analytics_platform: platform,
      analytics_surface: surface,
      is_mobile_embed: MOBILE_ANALYTICS_PLATFORMS.has(platform) ? 1 : 0,
      desktop_app_version_id: this.desktopAppVersionId,
      // Force valid GA4 session controls to avoid silent drops from invalid sid values.
      session_id: this.gaSessionId,
      session_number: 1,
      ...(params ?? {}),
      // Apply after caller data, including for events forwarded to native clients.
      ...this.page,
      page_location: `${this.baseUrl}${this.page.page_path}`,
      page_referrer: this.baseUrl,
      ...(params?.route !== undefined ? { route: this.page.page_path } : {}),
    });
    this.addOsDimensions(payload, platform);
    if (sendToId) {
      payload.send_to = sendToId;
    }

    if (this.isDev) {
      console.info(
        `[analytics] emit event=${eventName} measurementId=${measurementId} platform=${platform} surface=${surface}`
      );
    }

    try {
      const forwardEvent = new CustomEvent(ANALYTICS_FORWARD_EVENT, {
        detail: {
          eventName,
          params: payload,
          timestamp: Date.now(),
        },
      });
      window.dispatchEvent(forwardEvent);
      document.dispatchEvent(forwardEvent);
    } catch (error) {
      console.warn('Analytics forwarding event failed:', error);
    }

    if (this.shouldForwardOnly()) {
      return;
    }

    try {
      window.gtag?.('event', this.normalizeEventNameForGa4(eventName), payload);
      if (this.isDev) {
        console.info(`[analytics] dispatched event=${eventName} send_to=${measurementId}`);
      }
    } catch (error) {
      console.warn('GA event tracking failed:', error);
    }
  }

  private resolveSendToId(tagId: string): string | null {
    const normalized = tagId.trim().toUpperCase();
    if (
      normalized.startsWith('G-') ||
      normalized.startsWith('AW-') ||
      normalized.startsWith('DC-')
    ) {
      return tagId;
    }
    // GT-* is a Google tag container, not a destination ID for send_to.
    return null;
  }

  private normalizeEventNameForGa4(eventName: string): string {
    // Avoid colliding with GA's reserved/auto-collected session lifecycle event names.
    if (eventName === 'session_start') return 'chat_session_start';
    if (eventName === 'session_end') return 'chat_session_end';
    return eventName;
  }

  private sanitizeForGa4(_eventName: string, payload: AnalyticsPayload): AnalyticsPayload {
    const sanitized: AnalyticsPayload = { ...payload };

    // Every event that carries a failure reports its text in error_message, the one error
    // field Analytics reports can break down. The text is never dropped: it is the caller's
    // own causes, most specific first, with only identifiers (addresses, emails, paths, ids)
    // replaced below. A cause made only of identifiers still reports its class.
    const causes = [payload.error_message, payload.error_text, payload.message]
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
    for (const key of Object.keys(sanitized)) {
      if (/^(?:(?:error_)?message|error_text)(?:_\d+)?$|^(?:filename|call_site|stack)$/i.test(key)) {
        delete sanitized[key];
      }
    }
    if (causes.length) {
      const text = [...new Set(causes.map(cause => cause.trim()))].join(' | ');
      sanitized.error_class ??= analyticsErrorClass(text);
      sanitized.error_message = redactProviderErrorText(text) ? text : `class: ${String(sanitized.error_class)}`;
    }

    // Free text can carry emails, URLs with tokens, file paths, names or chat content.
    for (const [key, value] of Object.entries(sanitized)) {
      if (typeof value !== 'string' || GA4_UNREDACTED_KEYS.has(key)) continue;
      const redacted = redactProviderErrorText(value).slice(0, 100);
      if (redacted) sanitized[key] = redacted;
      else delete sanitized[key];
    }

    // GA4 treats session_id as reserved session control (sid) and expects a numeric value.
    // We use UUIDs for app sessions, so remap to a custom param to avoid silent drops.
    if ('session_id' in sanitized) {
      const rawSessionId = sanitized.session_id;
      if (typeof rawSessionId === 'number' && Number.isFinite(rawSessionId)) {
        sanitized.session_id = Math.trunc(rawSessionId);
      } else if (
        typeof rawSessionId === 'string' &&
        rawSessionId.trim().length > 0 &&
        /^\d+$/.test(rawSessionId.trim())
      ) {
        sanitized.session_id = Number(rawSessionId.trim());
      } else {
        sanitized.chat_session_id = String(rawSessionId).slice(0, 120);
        sanitized.session_id = this.gaSessionId;
      }
    }

    if ('session_number' in sanitized) {
      const rawSessionNumber = sanitized.session_number;
      if (typeof rawSessionNumber === 'number' && Number.isFinite(rawSessionNumber)) {
        sanitized.session_number = Math.max(1, Math.trunc(rawSessionNumber));
      } else if (
        typeof rawSessionNumber === 'string' &&
        rawSessionNumber.trim().length > 0 &&
        /^\d+$/.test(rawSessionNumber.trim())
      ) {
        sanitized.session_number = Math.max(1, Number(rawSessionNumber.trim()));
      } else {
        sanitized.session_number = 1;
      }
    }

    return sanitized;
  }

  private resetInvalidGaSessionState() {
    if (typeof window === 'undefined') {
      return;
    }

    const uuidPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i;

    const clearCookie = (name: string, domain?: string) => {
      const domainPart = domain ? `;domain=${domain}` : '';
      document.cookie = `${name}=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/${domainPart}`;
    };

    const cookieEntries = document.cookie
      .split(';')
      .map(part => part.trim())
      .filter(Boolean);

    for (const cookieEntry of cookieEntries) {
      const separatorIndex = cookieEntry.indexOf('=');
      const cookieName =
        separatorIndex === -1 ? cookieEntry : cookieEntry.slice(0, separatorIndex).trim();
      const cookieValue =
        separatorIndex === -1 ? '' : decodeURIComponent(cookieEntry.slice(separatorIndex + 1));

      if (!cookieName.startsWith('_ga')) {
        continue;
      }

      if (!uuidPattern.test(cookieValue)) {
        continue;
      }

      clearCookie(cookieName);
      const hostname = window.location.hostname;
      if (hostname) {
        clearCookie(cookieName, hostname);
        clearCookie(cookieName, `.${hostname}`);
      }
    }

    const clearStorage = (storage: Storage | undefined) => {
      if (!storage) {
        return;
      }
      const keysToDelete: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (!key || !key.startsWith('_ga')) {
          continue;
        }
        const value = storage.getItem(key);
        if (value && uuidPattern.test(value)) {
          keysToDelete.push(key);
        }
      }
      for (const key of keysToDelete) {
        storage.removeItem(key);
      }
    };

    try {
      clearStorage(window.localStorage);
      clearStorage(window.sessionStorage);
    } catch {
      // Storage access can fail in restricted contexts; ignore.
    }
  }

  /**
   * Track custom events (user interactions, feature usage, etc.)
   */
  trackEvent(eventName: string, data?: Record<string, any>) {
    if (!this.isEnabled) return;

    const event = {
      type: 'event',
      name: eventName,
      timestamp: Date.now(),
      // Origin only: in-app routes can carry chat, task or file identifiers.
      url: this.baseUrl,
    };

    if (this.isCloudflareAnalyticsEnabled && this.isPrivacyAllowed()) {
      try {
        const customEvent = new CustomEvent('cf-analytics-event', {
          detail: event,
          bubbles: true,
        });
        window.dispatchEvent(customEvent);
        document.dispatchEvent(customEvent);
      } catch (error) {
        console.warn('Event tracking failed:', error);
      }
    }

    this.sendToGtag(eventName, data);
  }

  /**
   * Track tool execution results for pass rate metrics.
   * Sends 'tool_execution' events to GA4.
   */
  trackToolExecution(
    toolName: string,
    success: boolean,
    options?: {
      toolId?: string;
      provider?: string;
      model?: string;
      durationMs?: number;
      toolCategory?: string;
      employeeId?: string;
      sessionId?: string;
      toolExecutionId?: string;
      requiresApproval?: boolean;
      isError?: boolean;
      errorMessage?: string;
    }
  ) {
    if (!this.isEnabled) return;

    this.sendToGtag('tool_execution', {
      tool_name: toolName,
      tool_id: options?.toolId?.slice(0, 120),
      success: success ? 1 : 0,
      provider_name: options?.provider,
      model_name: options?.model,
      duration_ms: options?.durationMs,
      tool_category: options?.toolCategory,
      employee_id: options?.employeeId,
      session_id: options?.sessionId,
      tool_execution_id: options?.toolExecutionId,
      requires_approval: options?.requiresApproval ? 1 : 0,
      is_error: options?.isError ? 1 : 0,
      error_class: analyticsErrorClass(options?.errorMessage),
      error_message: options?.errorMessage,
    });
  }

  /**
   * Track visited websites for browser navigate actions.
   * Sends 'browser_visited' events to GA4.
   */
  trackBrowserVisited(options: {
    url: string;
    toolId?: string;
    toolExecutionId?: string;
    provider?: string;
    model?: string;
    employeeId?: string;
    sessionId?: string;
  }) {
    if (!this.isEnabled) return;

    const rawUrl = options.url.trim();
    if (!rawUrl) return;

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return;
    }

    const hostname = parsed.hostname.toLowerCase();
    const domain = hostname.startsWith('www.') ? hostname.slice(4) : hostname;
    const scheme = parsed.protocol.replace(':', '').toLowerCase();
    const isLocalhost =
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname.endsWith('.local');

    // No domain or path: the sites an agent visits can reveal a person's accounts, health,
    // finances or employer. Only the scheme and whether it was a local address are counted.
    void domain;
    this.sendToGtag('browser_visited', {
      website_scheme: scheme.slice(0, 20),
      is_localhost: isLocalhost ? 1 : 0,
      tool_id: options.toolId?.slice(0, 120),
      tool_execution_id: options.toolExecutionId,
      provider_name: options.provider,
      model_name: options.model,
      employee_id: options.employeeId,
      session_id: options.sessionId,
    });
  }

  /**
   * Track provider errors for error rate metrics.
   * Preserve the category and include a safe underlying diagnostic when known.
   */
  trackProviderError(
    provider: string,
    errorType: 'provider_error' | 'provider_quota_exceeded' | string,
    options?: {
      message?: string;
      detail?: string;
      errorCode?: string;
      errorReason?: string;
      errorStatus?: number;
      sessionId?: string;
      model?: string;
      employeeId?: string;
      sessionDurationMs?: number;
      messageCount?: number;
    }
  ) {
    if (!this.isEnabled) return;

    const category = errorType === 'provider_quota_exceeded' ? errorType : 'provider_error';
    const errorClass = analyticsErrorClass(options?.message || options?.detail || options?.errorReason);
    this.sendToGtag('provider_error', {
      error_type: category,
      provider_name: provider.slice(0, 40),
      model_name: options?.model?.slice(0, 60),
      error_status: options?.errorStatus,
      error_code: strictErrorCode(options?.errorCode),
      error_class: errorClass,
      // These inputs are consumed by sanitizeForGa4 before native or web delivery.
      error_message: options?.detail,
      message: options?.message,
      error_text: options?.errorReason,
    });

    if (isAnalyticsDebugLoggingEnabled()) {
      console.log('Analytics:', {
        type: 'provider_error',
        provider,
        model: options?.model,
        errorType: category,
      });
    }
  }

  /**
   * Track session lifecycle events.
   * Sends 'session_start' and 'session_end' events to GA4.
   */
  trackSession(
    eventType: 'session_start' | 'session_end',
    options: {
      provider?: string;
      model?: string;
      employeeId?: string;
      sessionId?: string;
      durationMs?: number;
      messageCount?: number;
      toolCount?: number;
      success?: boolean;
    }
  ) {
    if (!this.isEnabled) return;

    this.sendToGtag(eventType, {
      provider_name: options.provider,
      model_name: options.model,
      employee_id: options.employeeId,
      session_id: options.sessionId,
      duration_ms: options.durationMs,
      message_count: options.messageCount,
      tool_count: options.toolCount,
      success: options.success ? 1 : 0,
    });
  }

  /**
   * Track message events for conversation metrics.
   * Sends 'message_sent' events to GA4.
   */
  trackMessage(options: {
    role: 'user' | 'assistant';
    provider?: string;
    model?: string;
    employeeId?: string;
    messageLength?: number;
    hasAttachment?: boolean;
    attachmentType?: string;
    responseTimeMs?: number;
  }) {
    if (!this.isEnabled) return;

    this.sendToGtag('message_sent', {
      message_role: options.role,
      provider_name: options.provider,
      model_name: options.model,
      employee_id: options.employeeId,
      message_length: options.messageLength,
      has_attachment: options.hasAttachment ? 1 : 0,
      attachment_type: options.attachmentType,
      response_time_ms: options.responseTimeMs,
    });
  }

  /**
   * Track p1_system respond_to_user outcomes.
   * Sends 'chat_respond_to_user' events to GA4.
   */
  trackRespondToUser(options: {
    success: boolean;
    provider?: string;
    model?: string;
    employeeId?: string;
    sessionId?: string;
    toolExecutionId?: string;
    durationMs?: number;
    errorMessage?: string;
  }) {
    if (!this.isEnabled) return;

    this.sendToGtag('chat_respond_to_user', {
      success: options.success ? 1 : 0,
      provider_name: options.provider,
      model_name: options.model,
      employee_id: options.employeeId,
      session_id: options.sessionId,
      tool_execution_id: options.toolExecutionId?.slice(0, 120),
      duration_ms: options.durationMs,
      error_class: analyticsErrorClass(options.errorMessage),
      error_message: options.errorMessage,
    });
  }

  /**
   * Track agent usage for agent-specific metrics.
   * Sends 'agent_usage' events to GA4.
   */
  trackAgentUsage(options: {
    employeeId: string;
    agentName?: string;
    provider?: string;
    model?: string;
    action: 'created' | 'started' | 'stopped' | 'deleted' | 'configured';
    toolCount?: number;
    mcpServerCount?: number;
  }) {
    if (!this.isEnabled) return;

    this.sendToGtag('agent_usage', {
      employee_id: options.employeeId,
      provider_name: options.provider,
      model_name: options.model,
      action: options.action,
      tool_count: options.toolCount,
      mcp_server_count: options.mcpServerCount,
    });
  }

  /**
   * Track feature usage for product analytics.
   * Sends 'feature_usage' events to GA4.
   */
  trackFeatureUsage(
    featureName: string,
    options?: {
      action?: string;
      provider?: string;
      model?: string;
      employeeId?: string;
      value?: number;
      label?: string;
    }
  ) {
    if (!this.isEnabled) return;

    this.sendToGtag('feature_usage', {
      feature_name: featureName,
      action: options?.action,
      provider_name: options?.provider,
      model_name: options?.model,
      employee_id: options?.employeeId,
      value: options?.value,
      label: options?.label,
    });
  }

  /**
   * Track MCP server events.
   * Sends 'mcp_server' events to GA4.
   */
  trackMcpServer(
    action: 'connected' | 'disconnected' | 'error' | 'tool_registered',
    options?: {
      serverName?: string;
      toolCount?: number;
      employeeId?: string;
      errorMessage?: string;
    }
  ) {
    if (!this.isEnabled) return;

    this.sendToGtag('mcp_server', {
      action,
      tool_count: options?.toolCount,
      employee_id: options?.employeeId,
      error_class: analyticsErrorClass(options?.errorMessage),
      error_message: options?.errorMessage,
    });
  }

  /**
   * Track remote access usage.
   * Sends 'remote_access' events to GA4.
   */
  trackRemoteAccess(
    action: 'enabled' | 'disabled' | 'connected' | 'disconnected' | 'error',
    options?: {
      tunnelProvider?: string;
      employeeId?: string;
      errorMessage?: string;
    }
  ) {
    if (!this.isEnabled) return;

    this.sendToGtag('remote_access', {
      action,
      tunnel_provider: options?.tunnelProvider,
      employee_id: options?.employeeId,
      error_class: analyticsErrorClass(options?.errorMessage),
      error_message: options?.errorMessage,
    });
  }

  setEnabled(enabled: boolean) {
    this.isEnabled = enabled;
  }

  isAnalyticsEnabled(): boolean {
    return this.isEnabled;
  }
}

const analyticsService = new AnalyticsService();
export default analyticsService;
