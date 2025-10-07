/**
 * Custom Analytics Service for Electron App
 * Tracks page views and user interactions as if they came from aglit.ai
 */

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

  constructor() {
    // Initialize analytics on load
    this.init();
  }

  private init() {
    // Set up custom location object that mimics web behavior
    this.setupCustomLocation();

    // Track initial page load
    this.trackPageView('/home', 'Aglit AI - Home');
  }

  private setupCustomLocation() {
    // Create a custom location object that Cloudflare can read
    const customLocation = {
      href: `${this.baseUrl}/home`,
      origin: this.baseUrl,
      hostname: 'aglit.ai',
      pathname: '/home',
      search: '',
      hash: '',
    };

    // Override window.location for analytics purposes (non-destructive)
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

    // Update our custom location
    this.updateCustomLocation(route);

    // Send to Cloudflare Analytics if available
    this.sendToCloudflare(event, additionalData);

    // Also track with console for debugging
    console.log('📊 Analytics:', {
      type: 'pageview',
      url: fullUrl,
      title: event.title,
      ...additionalData,
    });
  }

  private updateCustomLocation(route: string) {
    const aglit_location = (window as any).aglit_location;
    if (aglit_location) {
      aglit_location.href = `${this.baseUrl}${route}`;
      aglit_location.pathname = route;
    }
  }

  private sendToCloudflare(event: AnalyticsEvent, additionalData?: Record<string, any>) {
    try {
      // Let Cloudflare's script work automatically by updating document title and URL
      document.title = event.title || `Aglit AI - ${this.getPageTitle(event.page)}`;

      // Trigger a history change event that Cloudflare might detect
      if (window.history && typeof window.history.pushState === 'function') {
        // Create a synthetic popstate event for Cloudflare's automatic detection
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

  /**
   * Track custom events (user interactions, feature usage, etc.)
   */
  trackEvent(eventName: string, data?: Record<string, any>) {
    if (!this.isEnabled) return;

    const event = {
      type: 'event',
      name: eventName,
      timestamp: Date.now(),
      url: (window as any).aglit_location?.href || `${this.baseUrl}/home`,
      ...data,
    };

    // Let Cloudflare's script handle events automatically
    // Just dispatch a custom event for any listeners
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

  private getPageTitle(route: string): string {
    const routeTitles: Record<string, string> = {
      '/home': 'Home',
      '/agents': 'Agents',
      '/tasks': 'Tasks',
      '/tools': 'Tools',
      '/browser': 'Browser',
      '/terminal': 'Terminal',
      '/virtual-machine': 'Virtual Machine',
      '/settings': 'Settings',
    };

    // Extract base route for dynamic routes
    const baseRoute = route.split('/').slice(0, 2).join('/');
    return routeTitles[baseRoute] || routeTitles[route] || 'Page';
  }

  /**
   * Enable/disable analytics
   */
  setEnabled(enabled: boolean) {
    this.isEnabled = enabled;
  }

  /**
   * Get current analytics state
   */
  isAnalyticsEnabled(): boolean {
    return this.isEnabled;
  }
}

// Export singleton instance
export const analyticsService = new AnalyticsService();
export default analyticsService;
