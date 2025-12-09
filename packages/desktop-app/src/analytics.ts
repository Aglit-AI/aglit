/**
 * Custom Analytics Service for Electron App
 * Tracks page views and user interactions as if they came from aglit.ai
 */

const GA_MEASUREMENT_ID = 'G-9BD7CF7579';
const GA_SCRIPT_ID = 'aglit-ga-script';

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: any[]) => void;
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

class AnalyticsService {
  private baseUrl = 'https://aglit.ai';
  private isEnabled = true;
  private gtagInitialized = false;

  constructor() {
    this.init();
  }

  private init() {
    this.isEnabled = this.shouldEnable();
    this.setupCustomLocation();
    if (this.isEnabled) {
      this.ensureGtag();
    }
  }

  private shouldEnable() {
    if (typeof window === 'undefined') {
      return false;
    }
    const host = window.location.hostname || '';
    const isLocal =
      host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.local');
    const isDev =
      typeof import.meta !== 'undefined' &&
      typeof import.meta.env?.DEV === 'boolean' &&
      import.meta.env.DEV;
    return !isLocal && !isDev;
  }

  private ensureGtag() {
    if (this.gtagInitialized || !this.isEnabled) {
      return;
    }

    window.dataLayer = window.dataLayer || [];
    window.gtag =
      window.gtag ||
      function gtag() {
        window.dataLayer!.push(arguments);
      };

    if (!document.getElementById(GA_SCRIPT_ID)) {
      const script = document.createElement('script');
      script.id = GA_SCRIPT_ID;
      script.async = true;
      script.src = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;
      document.head?.appendChild(script);
    }

    window.gtag('js', new Date());
    window.gtag('config', GA_MEASUREMENT_ID, { send_page_view: false });
    this.gtagInitialized = true;
  }

  private setupCustomLocation() {
    const customLocation = {
      href: `${this.baseUrl}/home`,
      origin: this.baseUrl,
      hostname: 'aglit.ai',
      pathname: '/home',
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
  trackPageView(route: string, title?: string, additionalData?: Record<string, any>) {
    if (!this.isEnabled) return;

    const fullUrl = `${this.baseUrl}${route}`;
    const event: AnalyticsEvent = {
      page: route,
      title: title || `Aglit AI - ${this.getPageTitle(route)}`,
      referrer: document.referrer || this.baseUrl,
      timestamp: Date.now(),
      userAgent: navigator.userAgent,
    };

    this.updateCustomLocation(route);
    this.sendToCloudflare(event, additionalData);
    this.sendToGtag('page_view', { page_path: route });

    console.log('📊 Analytics:', {
      type: 'pageview',
      url: fullUrl,
      title: event.title,
      ...additionalData,
    });
  }

  private updateCustomLocation(route: string) {
    const aglit_location = window.aglit_location;
    if (aglit_location) {
      aglit_location.href = `${this.baseUrl}${route}`;
      aglit_location.pathname = route;
    }
  }

  private sendToCloudflare(event: AnalyticsEvent, _additionalData?: Record<string, any>) {
    try {
      document.title = event.title || `Aglit AI - ${this.getPageTitle(event.page)}`;

      if (window.history && typeof window.history.pushState === 'function') {
        window.dispatchEvent(
          new PopStateEvent('popstate', {
            state: {
              url: `${this.baseUrl}${event.page}`,
              title: document.title,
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
    if (!this.isEnabled) {
      return;
    }
    this.ensureGtag();
    try {
      window.gtag?.('event', eventName, params ?? {});
    } catch (error) {
      console.warn('GA event tracking failed:', error);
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
      url: window.aglit_location?.href || `${this.baseUrl}/home`,
      ...data,
    };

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

    this.sendToGtag(eventName, data);
  }

  private getPageTitle(route: string): string {
    const routeTitles: Record<string, string> = {
      '/home': 'Home',
      '/agents': 'Agents',
      '/tasks': 'Tasks',
      '/tools': 'Tools',
      '/browser': 'Browser',
      '/terminal': 'Terminal',
      '/settings': 'Settings',
    };

    const baseRoute = route.split('/').slice(0, 2).join('/');
    return routeTitles[baseRoute] || routeTitles[route] || 'Page';
  }

  /**
   * Track tool execution results for pass rate metrics.
   * Sends 'tool_execution' events to GA4.
   */
  trackToolExecution(toolName: string, success: boolean) {
    if (!this.isEnabled) return;

    this.sendToGtag('tool_execution', {
      tool_name: toolName,
      success: success ? 1 : 0,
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
