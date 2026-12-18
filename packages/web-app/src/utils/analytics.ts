import { analyticsPage } from '../../../shared-ui/src/utils/analyticsPage';
import { takeInstallerReport } from './installerReport';
import { isLocalWebAppHost } from '../config';

const GA_MEASUREMENT_ID = 'GT-KV6X9CD6';
const GA_SCRIPT_ID = 'aglit-ga-script';
/**
 * The Console and apps report to this property. With consent, the public website reports
 * there too, sharing the .aglit.ai _ga cookie, so one visitor keeps one id and their original
 * source from the website into the Console.
 */
const JOURNEY_MEASUREMENT_ID = 'G-9BD7CF7579';
const CONSENT_STORAGE_KEY = 'aglit_analytics_consent';
/** Fired on window after the analytics choice changes, so every control shows the same state. */
export const CONSENT_CHANGE_EVENT = 'aglit:analytics-consent-change';
/** Storage key for the saved choice; other tabs see changes through the storage event. */
export const CONSENT_STORAGE_KEY_NAME = CONSENT_STORAGE_KEY;
const ANONYMOUS_ID_STORAGE_KEY = 'aglit_analytics_anonymous_id';
const USER_ID_STORAGE_KEY = 'aglit_analytics_user_id';
const ANONYMOUS_ID_COOKIE_KEY = 'aglit_analytics_anonymous_id';
const ANONYMOUS_ID_QUERY_PARAM = 'aglit_anonymous_id';
const DEFAULT_ATTRIBUTION_MEDIUM = 'web_link';
const DEFAULT_ATTRIBUTION_CAMPAIGN = 'web_navigation';
const SCROLL_MILESTONES = [25, 50, 75, 90] as const;
const SECTION_INTERSECTION_THRESHOLD = 0.35;
const MAX_TRACKED_TEXT_LENGTH = 120;
const ANONYMOUS_ID_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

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
  // Only pseudonymous identifiers: never an email address or other contact detail.
  return trimmed.length > 0 && trimmed.length <= 128 && /^[A-Za-z0-9_-]+$/.test(trimmed)
    ? trimmed
    : null;
};

/**
 * True when the browser sends Global Privacy Control or Do Not Track. Treated as
 * an opt-out of analytics and of any sale or sharing of personal information.
 */
export const hasBrowserPrivacySignal = (): boolean => {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean; msDoNotTrack?: string };
  if (nav.globalPrivacyControl === true) {
    return true;
  }
  const dnt =
    nav.doNotTrack ??
    nav.msDoNotTrack ??
    (typeof window !== 'undefined' ? (window as Window & { doNotTrack?: string }).doNotTrack : undefined);
  return dnt === '1' || dnt === 'yes';
};

let analyticsLoaded = false;
let setupReport = takeInstallerReport();
let identityHydrated = false;
let anonymousIdCache: string | null = null;
let currentUserId: string | null = null;
let autoTrackingStarted = false;
let currentScrollPath = '';
let scrollMilestonesSeen = new Set<number>();
let scrollTicking = false;
let sectionObserver: IntersectionObserver | null = null;
let seenSectionKeys = new Set<string>();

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

const getCurrentPath = (): string => {
  if (typeof window === 'undefined') {
    return '/';
  }
  // Query strings can carry tokens, emails or invite codes; never send them.
  return window.location.pathname || '/';
};

// Only pass known public campaigns to GA. Never forward arbitrary URL values,
// private task names or full page URLs when configuring the initial visit.
const publicCampaigns = [
  ...['aglit', 'local', 'team', 'remote'].map(name => ['instagram', 'dm', name]),
  ['producthunt', 'referral', 'multiplayer'],
  ['github', 'organic', 'plugin_setup'],
  ['github', 'referral', 'plugin_shared_project'],
  ['npm', 'referral', 'cli_homepage'],
  ['youtube', 'organic_social', 'channel_setup'],
  ['youtube', 'organic_social', 'channel_mobile'],
  ...['community_desktop', 'community_mobile', 'community_shared_project', 'local_or_remote']
    .map(name => ['reddit', 'organic_social', name]),
  ...['youtube', 'reddit'].flatMap(source =>
    ['first_install', 'phone_setup', 'share_folder', 'team_wiki', 'first_pipeline', 'device_status', 'setup_roundup']
      .map(name => [source, 'organic_social', name])),
];

const landingCampaign = () => {
  if (window.location.hostname !== 'aglit.ai') return {};
  const params = new URLSearchParams(window.location.search);
  const match = publicCampaigns.find(([source, medium, name]) =>
    source === params.get('utm_source') && medium === params.get('utm_medium') && name === params.get('utm_campaign')
  );
  return match ? { campaign_source: match[0], campaign_medium: match[1], campaign_name: match[2] } : {};
};

const pageContext = (path = getCurrentPath()) => {
  const { hostname, origin } = window.location;
  const page = analyticsPage(path, isLocalWebAppHost(hostname) ? 'Console' : 'Home');
  return {
    ...page,
    page_location: origin + page.page_path,
    page_referrer: document.referrer ? (parseUrl(document.referrer)?.origin ?? '') : '',
    current_path: page.page_path,
  };
};

const hydrateIdentityState = () => {
  if (identityHydrated || typeof window === 'undefined') {
    return;
  }
  if (getConsentStatus() !== 'granted') return;
  currentUserId = normalizeUserId(readStorageValue(USER_ID_STORAGE_KEY));
  identityHydrated = true;
};

const getAnonymousAnalyticsIdInternal = (): string => {
  if (getConsentStatus() !== 'granted') {
    // No persistent identifier (cookie, storage or link parameter) without consent.
    return '';
  }

  if (anonymousIdCache) return anonymousIdCache;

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

// The Console already reports to the journey property itself; only the website adds it here.
const configureTargets = (params: Record<string, unknown>) => {
  window.gtag?.('config', GA_MEASUREMENT_ID, params);
  if (!isLocalWebAppHost(window.location.hostname)) {
    window.gtag?.('config', JOURNEY_MEASUREMENT_ID, params);
  }
};

const applyIdentityToAnalytics = (initial = false) => {
  if (!canTrack() || typeof window === 'undefined') {
    return;
  }

  const anonymousId = getAnonymousAnalyticsIdInternal();
  configureTargets({
    send_page_view: false,
    update: !initial,
    ...(initial ? landingCampaign() : {}),
    ...pageContext(),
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
  // In the signed-in Console, visible text can be chat, task or file names, so
  // only explicit labels are sent there.
  const isConsole = typeof window !== 'undefined' && isLocalWebAppHost(window.location.hostname);
  const textLabel =
    explicitLabel ||
    (isConsole
      ? undefined
      : toCompactText(target.getAttribute('aria-label')) || toCompactText(target.textContent));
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
    clickPayload.link_url = parsed ? `${parsed.origin}${parsed.pathname}` : undefined;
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
  }
  if (anonymousId) {
    base.anonymous_id = anonymousId;
  }
  base.auth_state = currentUserId ? 'authenticated' : 'anonymous';
  base.user_id_present = Boolean(currentUserId);

  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined) {
      continue;
    }
    base[key] = value;
  }

  // Override caller-supplied titles and URLs, including on click and scroll events.
  const path = typeof params.page_path === 'string' ? params.page_path : undefined;
  return { ...base, ...pageContext(path) };
};

/**
 * Get the stored consent status from localStorage
 */
export const getConsentStatus = (): ConsentStatus => {
  if (typeof window === 'undefined') {
    return 'pending';
  }
  if (hasBrowserPrivacySignal()) {
    return 'denied';
  }
  const stored = readStorageValue(CONSENT_STORAGE_KEY);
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

  // Consent mode starts with everything denied; analytics storage is granted
  // only because the user explicitly accepted. Ads signals stay denied.
  window.gtag('consent', 'default', {
    analytics_storage: 'denied',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
  });
  window.gtag('consent', 'update', { analytics_storage: 'granted' });
  window.gtag('set', { allow_google_signals: false, allow_ad_personalization_signals: false });

  if (!document.getElementById(GA_SCRIPT_ID)) {
    const script = document.createElement('script');
    script.id = GA_SCRIPT_ID;
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;
    document.head?.appendChild(script);
  }

  window.gtag('js', new Date());
  analyticsLoaded = true;
  applyIdentityToAnalytics(true);
  const report = setupReport;
  setupReport = undefined;
  if (report && /^\/download\/?$/.test(window.location.pathname)) {
    trackEvent(report.event, report.params);
  }
  startAutoTracking();
  registerPageContext();
};

const clearAnalyticsIdentity = () => {
  if (getConsentStatus() === 'denied') setupReport = undefined;
  currentUserId = null;
  identityHydrated = false;
  removeStorageValue(USER_ID_STORAGE_KEY);
  window.gtag?.('consent', 'update', {
    analytics_storage: 'denied',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
  });
  analyticsLoaded = false;
  anonymousIdCache = null;
  removeStorageValue(ANONYMOUS_ID_STORAGE_KEY);
  writeCookieValue(ANONYMOUS_ID_COOKIE_KEY, '', 0);
};

// A refusal in another tab also invalidates this tab's cached identifiers.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if ((event.key === CONSENT_STORAGE_KEY || event.key === null) && getConsentStatus() !== 'granted') {
      clearAnalyticsIdentity();
    }
  });
}

/**
 * Save consent status to localStorage and load analytics if granted
 */
export const setConsentStatus = (status: 'granted' | 'denied'): void => {
  if (typeof window === 'undefined') {
    return;
  }
  // A browser privacy signal always wins over a stored or clicked choice.
  const effective = hasBrowserPrivacySignal() ? 'denied' : status;
  writeStorageValue(CONSENT_STORAGE_KEY, effective);
  try {
    window.dispatchEvent(new CustomEvent(CONSENT_CHANGE_EVENT, { detail: effective }));
  } catch {
    // Older browsers without CustomEvent still save the choice.
  }

  if (effective === 'denied') {
    setupReport = undefined;
    clearAnalyticsIdentity();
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

  if (isDev() || isLocalhost()) {
    return false;
  }

  // Only load if consent was previously granted
  const consentStatus = getConsentStatus();
  if (consentStatus !== 'granted') {
    clearAnalyticsIdentity();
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
  if (getConsentStatus() !== 'granted') return;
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
  const pagePath = path || getCurrentPath();
  registerPageContext(pagePath);
  configureTargets({
    update: true,
    send_page_view: false,
    ...pageContext(pagePath),
  });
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
  if (anonymousId) {
    parsed.searchParams.set('aglit_anonymous_id', anonymousId);
  }

  return parsed.toString();
};

export const trackLinkClick = (action: string, rawUrl: string, params?: AnalyticsParams) => {
  const parsed = parseUrl(rawUrl);
  trackEvent(action, {
    ...params,
    link_url: parsed ? `${parsed.origin}${parsed.pathname}` : undefined,
    target_domain: parsed?.hostname,
    target_path: parsed?.pathname,
    is_cross_domain: parsed ? isCrossDomainUrl(parsed) : undefined,
  });
};
