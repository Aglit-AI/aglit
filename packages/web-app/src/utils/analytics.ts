const GA_MEASUREMENT_ID =
  (typeof import.meta !== 'undefined'
    ? (import.meta.env?.VITE_WEB_GA_MEASUREMENT_ID ?? '').trim()
    : '') || 'G-EHS95CR4P2';
const GA_SCRIPT_ID = 'aglit-ga-script';
const CONSENT_STORAGE_KEY = 'aglit_analytics_consent';
const ANONYMOUS_ID_STORAGE_KEY = 'aglit_analytics_anonymous_id';
const USER_ID_STORAGE_KEY = 'aglit_analytics_user_id';
const ANONYMOUS_ID_COOKIE_KEY = 'aglit_analytics_anonymous_id';
const ANONYMOUS_ID_QUERY_PARAM = 'aglit_anonymous_id';
const DEFAULT_ATTRIBUTION_MEDIUM = 'web_link';
const DEFAULT_ATTRIBUTION_CAMPAIGN = 'web_navigation';
const CROSS_DOMAIN_LINKER_DOMAINS = ['aglit.ai', 'app.aglit.ai', 'store.aglit.ai'] as const;
const SCROLL_MILESTONES = [25, 50, 75, 90] as const;
const SECTION_INTERSECTION_THRESHOLD = 0.35;
const MAX_TRACKED_TEXT_LENGTH = 120;
const ANONYMOUS_ID_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
let missingMeasurementIdLogged = false;

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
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

const getSharedCookieDomain = (): string | undefined => {
  if (typeof window === 'undefined') {
    return undefined;
  }
  const host = window.location.hostname || '';
  if (host === 'aglit.ai' || host.endsWith('.aglit.ai')) {
    return '.aglit.ai';
  }
  return undefined;
};

const readCookieValue = (name: string): string | null => {
  if (typeof document === 'undefined') {
    return null;
  }
  const escaped = name.replace(/[-[\]/{}()*+?.\\^$|]/g, '\\$&');
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  if (!match) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
};

const writeCookieValue = (name: string, value: string, maxAgeSeconds: number) => {
  if (typeof document === 'undefined') {
    return;
  }
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'path=/',
    `Max-Age=${maxAgeSeconds}`,
    'SameSite=Lax',
  ];
  const domain = getSharedCookieDomain();
  if (domain) {
    parts.push(`Domain=${domain}`);
  }
  if (typeof window !== 'undefined' && window.location.protocol === 'https:') {
    parts.push('Secure');
  }
  document.cookie = parts.join('; ');
};

const readStorageValue = (key: string): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const writeStorageValue = (key: string, value: string) => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage write failures.
  }
};

const removeStorageValue = (key: string) => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage remove failures.
  }
};

const generateAnonymousId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `anon-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
};

const toCompactText = (value: string | null | undefined): string | undefined => {
  if (!value) {
    return undefined;
  }
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return undefined;
  }
  return normalized.slice(0, MAX_TRACKED_TEXT_LENGTH);
};

const normalizeUserId = (userId: string | null | undefined): string | null => {
  if (typeof userId !== 'string') {
    return null;
  }
  const trimmed = userId.trim();
  return trimmed.length > 0 && trimmed.length <= 128 ? trimmed : null;
};

let analyticsLoaded = false;
let identityHydrated = false;
let anonymousIdCache: string | null = null;
let currentUserId: string | null = null;
let autoTrackingStarted = false;
let webVitalsTrackingStarted = false;
let currentScrollPath = '';
let scrollMilestonesSeen = new Set<number>();
let scrollTicking = false;
let sectionObserver: IntersectionObserver | null = null;
let seenSectionKeys = new Set<string>();

const canTrack = (): boolean => getConsentStatus() === 'granted' && analyticsLoaded;

const hasValidGaMeasurementId = (): boolean => GA_MEASUREMENT_ID.length > 0;

const logMissingMeasurementId = () => {
  if (missingMeasurementIdLogged) {
    return;
  }
  missingMeasurementIdLogged = true;
  console.warn(
    '[analytics] VITE_WEB_GA_MEASUREMENT_ID is not configured; skipping Google Analytics for web-app.'
  );
};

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

const getCurrentPath = (): string => {
  if (typeof window === 'undefined') {
    return '/';
  }
  return `${window.location.pathname || '/'}${window.location.search || ''}`;
};

const hydrateIdentityState = () => {
  if (identityHydrated || typeof window === 'undefined') {
    return;
  }
  currentUserId = normalizeUserId(readStorageValue(USER_ID_STORAGE_KEY));
  identityHydrated = true;
};

const getAnonymousAnalyticsIdInternal = (): string => {
  if (anonymousIdCache) {
    return anonymousIdCache;
  }

  let queryValue: string | null = null;
  if (typeof window !== 'undefined') {
    queryValue = normalizeUserId(
      new URLSearchParams(window.location.search).get(ANONYMOUS_ID_QUERY_PARAM)
    );
  }
  const storageValue = readStorageValue(ANONYMOUS_ID_STORAGE_KEY);
  const cookieValue = readCookieValue(ANONYMOUS_ID_COOKIE_KEY);
  const existing = queryValue || normalizeUserId(storageValue) || normalizeUserId(cookieValue);
  const nextValue = existing || generateAnonymousId();

  writeStorageValue(ANONYMOUS_ID_STORAGE_KEY, nextValue);
  writeCookieValue(ANONYMOUS_ID_COOKIE_KEY, nextValue, ANONYMOUS_ID_COOKIE_MAX_AGE_SECONDS);
  anonymousIdCache = nextValue;
  return nextValue;
};

const applyIdentityToAnalytics = () => {
  if (!analyticsLoaded || typeof window === 'undefined') {
    return;
  }

  const anonymousId = getAnonymousAnalyticsIdInternal();
  window.gtag?.('config', GA_MEASUREMENT_ID, {
    send_page_view: false,
    user_id: currentUserId ?? null,
  });
  window.gtag?.('set', 'user_properties', {
    auth_state: currentUserId ? 'authenticated' : 'anonymous',
    anonymous_id: anonymousId,
  });
};

const resetScrollMilestones = (pagePath?: string) => {
  currentScrollPath = pagePath || getCurrentPath();
  scrollMilestonesSeen = new Set<number>();
};

const refreshSectionObservers = (pagePath?: string) => {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }
  const path = pagePath || getCurrentPath();

  if (!('IntersectionObserver' in window)) {
    return;
  }

  sectionObserver?.disconnect();
  sectionObserver = null;
  seenSectionKeys = new Set<string>();

  const sections = Array.from(document.querySelectorAll<HTMLElement>('[data-analytics-section]'));
  if (sections.length === 0) {
    return;
  }

  sectionObserver = new IntersectionObserver(
    entries => {
      if (!canTrack()) {
        return;
      }
      for (const entry of entries) {
        if (!entry.isIntersecting || entry.intersectionRatio < SECTION_INTERSECTION_THRESHOLD) {
          continue;
        }
        const element = entry.target as HTMLElement;
        const sectionName = toCompactText(element.dataset.analyticsSection);
        if (!sectionName) {
          continue;
        }
        const sectionKey = `${path}::${sectionName}`;
        if (seenSectionKeys.has(sectionKey)) {
          continue;
        }
        seenSectionKeys.add(sectionKey);
        trackEvent('section_view', {
          page_path: path,
          section_name: sectionName,
          visible_ratio: Number(entry.intersectionRatio.toFixed(2)),
        });
      }
    },
    {
      threshold: [SECTION_INTERSECTION_THRESHOLD],
    }
  );

  for (const section of sections) {
    sectionObserver.observe(section);
  }
};

const registerPageContext = (pagePath?: string) => {
  const normalizedPath = pagePath || getCurrentPath();
  resetScrollMilestones(normalizedPath);
  if (typeof window !== 'undefined') {
    window.requestAnimationFrame(() => {
      refreshSectionObservers(normalizedPath);
    });
  }
};

const startWebVitalsTracking = () => {
  if (webVitalsTrackingStarted || typeof window === 'undefined') {
    return;
  }
  if (typeof PerformanceObserver === 'undefined') {
    return;
  }

  webVitalsTrackingStarted = true;
  const initialPath = getCurrentPath();
  const reported = new Set<string>();
  const reportMetric = (metricName: 'FCP' | 'LCP' | 'CLS', metricValue: number) => {
    if (!Number.isFinite(metricValue) || reported.has(metricName)) {
      return;
    }
    reported.add(metricName);
    trackEvent('web_vital', {
      metric_name: metricName,
      metric_value: Number(metricValue.toFixed(4)),
      page_path: initialPath,
    });
  };

  try {
    const paintObserver = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (entry.name === 'first-contentful-paint') {
          reportMetric('FCP', entry.startTime);
          paintObserver.disconnect();
          break;
        }
      }
    });
    paintObserver.observe({ type: 'paint', buffered: true });
  } catch {
    // Ignore browser support issues.
  }

  try {
    let latestLcp = 0;
    const lcpObserver = new PerformanceObserver(list => {
      const entries = list.getEntries();
      const last = entries[entries.length - 1];
      if (last) {
        latestLcp = last.startTime;
      }
    });
    lcpObserver.observe({ type: 'largest-contentful-paint', buffered: true });

    const flushLcp = () => {
      if (latestLcp > 0) {
        reportMetric('LCP', latestLcp);
      }
      lcpObserver.disconnect();
    };

    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState === 'hidden') {
          flushLcp();
        }
      },
      { once: true }
    );
    window.addEventListener('pagehide', flushLcp, { once: true });
  } catch {
    // Ignore browser support issues.
  }

  try {
    let clsValue = 0;
    const clsObserver = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
        if (!shift.hadRecentInput && typeof shift.value === 'number') {
          clsValue += shift.value;
        }
      }
    });
    clsObserver.observe({ type: 'layout-shift', buffered: true });

    const flushCls = () => {
      reportMetric('CLS', clsValue);
      clsObserver.disconnect();
    };

    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState === 'hidden') {
          flushCls();
        }
      },
      { once: true }
    );
    window.addEventListener('pagehide', flushCls, { once: true });
  } catch {
    // Ignore browser support issues.
  }
};

const handleScrollTracking = () => {
  if (!canTrack() || typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  const path = getCurrentPath();
  if (path !== currentScrollPath) {
    registerPageContext(path);
  }

  const doc = document.documentElement;
  const maxScrollable = Math.max(0, doc.scrollHeight - window.innerHeight);
  if (maxScrollable <= 0) {
    return;
  }

  const depth = Math.round((window.scrollY / maxScrollable) * 100);
  for (const milestone of SCROLL_MILESTONES) {
    if (depth >= milestone && !scrollMilestonesSeen.has(milestone)) {
      scrollMilestonesSeen.add(milestone);
      trackEvent('scroll_depth_reached', {
        page_path: currentScrollPath || path,
        scroll_depth_percent: milestone,
      });
    }
  }
};

const handleClickTracking = (event: MouseEvent) => {
  if (!canTrack()) {
    return;
  }

  const rawTarget = event.target;
  if (!(rawTarget instanceof Element)) {
    return;
  }

  const target = rawTarget.closest<HTMLElement>(
    'a,button,[role="button"],input[type="button"],input[type="submit"],[data-analytics-click]'
  );
  if (!target || target.dataset.analyticsSkip === 'true') {
    return;
  }

  const pagePath = getCurrentPath();
  const sectionName = toCompactText(
    target.closest<HTMLElement>('[data-analytics-section]')?.dataset.analyticsSection
  );
  const explicitEventName = toCompactText(target.dataset.analyticsEvent);
  const explicitLabel = toCompactText(target.dataset.analyticsLabel);
  const textLabel =
    explicitLabel ||
    toCompactText(target.getAttribute('aria-label')) ||
    toCompactText(target.textContent);
  const classNames = Array.from(target.classList).slice(0, 4).join(' ') || undefined;

  const clickPayload: AnalyticsParams = {
    page_path: pagePath,
    section_name: sectionName,
    element_tag: target.tagName.toLowerCase(),
    element_id: target.id || undefined,
    element_classes: classNames,
    click_label: textLabel,
    element_role: target.getAttribute('role') || undefined,
  };

  if (target instanceof HTMLAnchorElement) {
    const parsed = parseUrl(target.href);
    clickPayload.link_url = parsed?.toString() || target.href;
    clickPayload.target_domain = parsed?.hostname;
    clickPayload.target_path = parsed?.pathname;
    clickPayload.is_cross_domain = parsed ? isCrossDomainUrl(parsed) : undefined;
  }

  trackEvent(explicitEventName || 'web_click', clickPayload);
};

const startAutoTracking = () => {
  if (autoTrackingStarted || typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  const onScroll = () => {
    if (scrollTicking) {
      return;
    }
    scrollTicking = true;
    window.requestAnimationFrame(() => {
      scrollTicking = false;
      handleScrollTracking();
    });
  };

  document.addEventListener('click', handleClickTracking, true);
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });

  autoTrackingStarted = true;
  registerPageContext();
};

const withDomainContext = (params: AnalyticsParams = {}): Record<string, AnalyticsParamValue> => {
  hydrateIdentityState();
  const anonymousId = getAnonymousAnalyticsIdInternal();
  const base: Record<string, AnalyticsParamValue> = {};

  if (typeof window !== 'undefined') {
    base.current_domain = window.location.hostname || 'unknown';
    base.current_path = window.location.pathname || '/';
  }
  base.anonymous_id = anonymousId;
  base.auth_state = currentUserId ? 'authenticated' : 'anonymous';
  base.user_id_present = Boolean(currentUserId);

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
 * Load Google Analytics scripts and initialize tracking.
 * Only call this AFTER user has granted consent.
 */
const loadGoogleAnalytics = (): void => {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  if (!hasValidGaMeasurementId()) {
    logMissingMeasurementId();
    return;
  }

  if (analyticsLoaded) {
    return;
  }

  hydrateIdentityState();
  getAnonymousAnalyticsIdInternal();

  // Initialize the same primitives as the standard gtag snippet.
  window.dataLayer = window.dataLayer || [];
  window.gtag =
    window.gtag ||
    function gtag() {
      window.dataLayer!.push(arguments);
    };

  // Tracking is only initialized after explicit consent.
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

  window.gtag('set', 'linker', {
    domains: [...CROSS_DOMAIN_LINKER_DOMAINS],
    accept_incoming: true,
    decorate_forms: true,
  });
  window.gtag('js', new Date());
  window.gtag('config', GA_MEASUREMENT_ID, { send_page_view: false });
  analyticsLoaded = true;
  applyIdentityToAnalytics();
  startAutoTracking();
  startWebVitalsTracking();
  registerPageContext();
};

/**
 * Save consent status to localStorage and load analytics if granted
 */
export const setConsentStatus = (status: 'granted' | 'denied'): void => {
  if (typeof window === 'undefined') {
    return;
  }
  localStorage.setItem(CONSENT_STORAGE_KEY, status);

  if (status === 'denied') {
    window.gtag?.('consent', 'update', {
      analytics_storage: 'denied',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
    });
    return;
  }

  if (analyticsLoaded) {
    window.gtag?.('consent', 'update', {
      analytics_storage: 'granted',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
    });
    return;
  }

  // Only load analytics scripts if consent is granted.
  if (status === 'granted' && !isDev() && !isLocalhost()) {
    loadGoogleAnalytics();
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

  if (!hasValidGaMeasurementId()) {
    logMissingMeasurementId();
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

  return true;
};

export const getAnonymousAnalyticsId = (): string => {
  hydrateIdentityState();
  return getAnonymousAnalyticsIdInternal();
};

export const setAnalyticsUserIdentity = (userId: string | null | undefined): void => {
  hydrateIdentityState();
  const previousUserId = currentUserId;
  currentUserId = normalizeUserId(userId);

  if (currentUserId) {
    writeStorageValue(USER_ID_STORAGE_KEY, currentUserId);
  } else {
    removeStorageValue(USER_ID_STORAGE_KEY);
  }

  if (!analyticsLoaded) {
    return;
  }

  applyIdentityToAnalytics();

  if (!previousUserId && currentUserId) {
    trackEvent('identity_linked', {
      identity_transition: 'anonymous_to_authenticated',
    });
    return;
  }

  if (previousUserId && !currentUserId) {
    trackEvent('identity_cleared', {
      identity_transition: 'authenticated_to_anonymous',
    });
  }
};

export const trackPageView = (path?: string) => {
  if (!canTrack()) {
    return;
  }
  const pagePath =
    path ||
    (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/');
  registerPageContext(pagePath);
  window.gtag?.(
    'event',
    'page_view',
    withDomainContext({
      page_path: pagePath,
      send_to: GA_MEASUREMENT_ID,
    })
  );
};

export const trackEvent = (action: string, params?: AnalyticsParams) => {
  if (!canTrack()) {
    return;
  }
  window.gtag?.(
    'event',
    action,
    withDomainContext({
      ...params,
      send_to: GA_MEASUREMENT_ID,
    })
  );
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

  const anonymousId = getAnonymousAnalyticsIdInternal();
  const sourceDomain = window.location.hostname || 'unknown';
  parsed.searchParams.set('utm_source', options.source || sourceDomain);
  parsed.searchParams.set('utm_medium', options.medium || DEFAULT_ATTRIBUTION_MEDIUM);
  parsed.searchParams.set('utm_campaign', options.campaign || DEFAULT_ATTRIBUTION_CAMPAIGN);
  if (options.content) {
    parsed.searchParams.set('utm_content', options.content);
  }
  parsed.searchParams.set('aglit_ref_domain', sourceDomain);
  parsed.searchParams.set('aglit_ref_path', window.location.pathname || '/');
  parsed.searchParams.set('aglit_anonymous_id', anonymousId);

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
