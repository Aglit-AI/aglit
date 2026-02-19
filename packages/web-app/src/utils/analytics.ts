const GA_MEASUREMENT_ID = 'G-9BD7CF7579';
const GA_SCRIPT_ID = 'aglit-ga-script';
const CF_BEACON_TOKEN = '58c5226a19d348ce9239a22c628c4f9e';
const CF_SCRIPT_ID = 'aglit-cf-beacon';
const CONSENT_STORAGE_KEY = 'aglit_analytics_consent';
const DEFAULT_ATTRIBUTION_MEDIUM = 'web_link';
const DEFAULT_ATTRIBUTION_CAMPAIGN = 'web_navigation';

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: any[]) => void;
  }
}

export type ConsentStatus = 'granted' | 'denied' | 'pending';
type AnalyticsParamValue = string | number | boolean;
export type AnalyticsParams = Record<string, AnalyticsParamValue | null | undefined>;
export type FunnelEventName =
  | 'lp_view'
  | 'cta_watch_demo_click'
  | 'cta_download_click'
  | 'os_selected'
  | 'download_started'
  | 'installer_opened'
  | 'onboarding_completed'
  | (string & {});
type TrackedUrlOptions = {
  source?: string;
  medium?: string;
  campaign?: string;
  content?: string;
  forceAttribution?: boolean;
};

const isLocalhost = () => {
  if (typeof window === 'undefined') {
    return false;
  }
  const host = window.location.hostname || '';
  return (
    host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.local')
  );
};

const isDev = () => {
  return (
    typeof import.meta !== 'undefined' &&
    typeof import.meta.env?.DEV === 'boolean' &&
    import.meta.env.DEV
  );
};

let analyticsLoaded = false;

const canTrack = (): boolean => getConsentStatus() === 'granted' && analyticsLoaded;

const parseUrl = (rawUrl: string): URL | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return new URL(rawUrl, window.location.href);
  } catch {
    return null;
  }
};

const isCrossDomainUrl = (url: URL): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  return url.origin !== window.location.origin;
};

const withDomainContext = (params: AnalyticsParams = {}): Record<string, AnalyticsParamValue> => {
  const base: Record<string, AnalyticsParamValue> = {};

  if (typeof window !== 'undefined') {
    base.current_domain = window.location.hostname || 'unknown';
    base.current_path = window.location.pathname || '/';
  }

  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined) {
      continue;
    }
    base[key] = value;
  }

  return base;
};

/**
 * Get the stored consent status from localStorage
 */
export const getConsentStatus = (): ConsentStatus => {
  if (typeof window === 'undefined') {
    return 'pending';
  }
  const stored = localStorage.getItem(CONSENT_STORAGE_KEY);
  if (stored === 'granted' || stored === 'denied') {
    return stored;
  }
  return 'pending';
};

/**
 * Load Cloudflare Web Analytics beacon script
 */
const loadCloudflareBeacon = (): void => {
  if (typeof document === 'undefined') {
    return;
  }
  if (document.getElementById(CF_SCRIPT_ID)) {
    return;
  }
  const script = document.createElement('script');
  script.id = CF_SCRIPT_ID;
  script.defer = true;
  script.src = 'https://static.cloudflareinsights.com/beacon.min.js';
  script.setAttribute('data-cf-beacon', JSON.stringify({ token: CF_BEACON_TOKEN }));
  document.head?.appendChild(script);
};

/**
 * Load Google Analytics scripts and initialize tracking.
 * Only call this AFTER user has granted consent.
 */
const loadGoogleAnalytics = (): void => {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  if (analyticsLoaded) {
    return;
  }

  window.dataLayer = window.dataLayer || [];
  window.gtag =
    window.gtag ||
    function gtag() {
      window.dataLayer!.push(arguments);
    };

  // Set consent to granted since we only load after consent
  window.gtag('consent', 'default', {
    analytics_storage: 'granted',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
  });

  if (!document.getElementById(GA_SCRIPT_ID)) {
    const script = document.createElement('script');
    script.id = GA_SCRIPT_ID;
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;
    document.head?.appendChild(script);
  }

  window.gtag('js', new Date());
  window.gtag('config', GA_MEASUREMENT_ID, { send_page_view: true });

  analyticsLoaded = true;
};

/**
 * Save consent status to localStorage and load analytics if granted
 */
export const setConsentStatus = (status: 'granted' | 'denied'): void => {
  if (typeof window === 'undefined') {
    return;
  }
  localStorage.setItem(CONSENT_STORAGE_KEY, status);

  // Only load analytics scripts if consent is granted
  if (status === 'granted' && !isDev() && !isLocalhost()) {
    loadGoogleAnalytics();
    loadCloudflareBeacon();
  }
};

/**
 * Initialize analytics ONLY if user has previously granted consent.
 * No scripts are loaded until explicit consent is given.
 */
export const initAnalytics = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  if (isDev() || isLocalhost()) {
    return false;
  }

  // Only load if consent was previously granted
  const consentStatus = getConsentStatus();
  if (consentStatus !== 'granted') {
    return false;
  }

  loadGoogleAnalytics();
  loadCloudflareBeacon();

  return true;
};

export const trackPageView = (path?: string) => {
  if (!canTrack()) {
    return;
  }
  const pagePath =
    path ||
    (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/');
  window.gtag?.('event', 'page_view', withDomainContext({ page_path: pagePath }));
};

export const trackEvent = (action: string, params?: AnalyticsParams) => {
  if (!canTrack()) {
    return;
  }
  window.gtag?.('event', action, withDomainContext(params));
};

export const trackFunnelEvent = (eventName: FunnelEventName, params?: AnalyticsParams) => {
  trackEvent(eventName, params);
};

export const trackOnboardingCompleted = (params?: AnalyticsParams) => {
  trackFunnelEvent('onboarding_completed', params);
};

export const buildTrackedExternalUrl = (
  rawUrl: string,
  options: TrackedUrlOptions = {}
): string => {
  const parsed = parseUrl(rawUrl);
  if (!parsed || typeof window === 'undefined') {
    return rawUrl;
  }

  const shouldAddAttribution = options.forceAttribution || isCrossDomainUrl(parsed);
  if (!shouldAddAttribution) {
    return parsed.toString();
  }

  const sourceDomain = window.location.hostname || 'unknown';
  parsed.searchParams.set('utm_source', options.source || sourceDomain);
  parsed.searchParams.set('utm_medium', options.medium || DEFAULT_ATTRIBUTION_MEDIUM);
  parsed.searchParams.set('utm_campaign', options.campaign || DEFAULT_ATTRIBUTION_CAMPAIGN);
  if (options.content) {
    parsed.searchParams.set('utm_content', options.content);
  }
  parsed.searchParams.set('aglit_ref_domain', sourceDomain);
  parsed.searchParams.set('aglit_ref_path', window.location.pathname || '/');

  return parsed.toString();
};

export const trackLinkClick = (action: string, rawUrl: string, params?: AnalyticsParams) => {
  const parsed = parseUrl(rawUrl);
  trackEvent(action, {
    ...params,
    link_url: parsed?.toString() || rawUrl,
    target_domain: parsed?.hostname,
    target_path: parsed ? `${parsed.pathname}${parsed.search}` : undefined,
    is_cross_domain: parsed ? isCrossDomainUrl(parsed) : undefined,
  });
};
