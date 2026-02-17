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
    const isDev =
      typeof import.meta !== 'undefined' &&
      typeof import.meta.env?.DEV === 'boolean' &&
      import.meta.env.DEV;
    if (isDev) {
      return false;
    }

    // Packaged Electron serves UI from localhost on every OS, including Windows.
    if ((window as any).electronAPI) {
      return true;
    }

    const host = window.location.hostname || '';
    const isLocal =
      host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.local');
    return !isLocal;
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
  trackToolExecution(
    toolName: string,
    success: boolean,
    options?: {
      provider?: string;
      model?: string;
      durationMs?: number;
      toolCategory?: string;
      agentId?: string;
      requiresApproval?: boolean;
      isError?: boolean;
      errorMessage?: string;
    }
  ) {
    if (!this.isEnabled) return;

    this.sendToGtag('tool_execution', {
      tool_name: toolName,
      success: success ? 1 : 0,
      provider_name: options?.provider,
      model_name: options?.model,
      duration_ms: options?.durationMs,
      tool_category: options?.toolCategory,
      agent_id: options?.agentId,
      requires_approval: options?.requiresApproval ? 1 : 0,
      is_error: options?.isError ? 1 : 0,
      error_message: options?.errorMessage?.slice(0, 100),
    });
  }

  /**
   * Track provider errors for error rate metrics.
   * Sends 'provider_error' events to GA4 with provider name, model, and error type.
   */
  trackProviderError(
    provider: string,
    errorType: 'provider_error' | 'provider_quota_exceeded' | string,
    options?: {
      message?: string;
      model?: string;
      agentId?: string;
      sessionDurationMs?: number;
      messageCount?: number;
    }
  ) {
    if (!this.isEnabled) return;

    // Truncate error message to prevent huge payloads
    const truncatedMessage = options?.message?.slice(0, 200);

    this.sendToGtag('provider_error', {
      provider_name: provider,
      model_name: options?.model,
      error_type: errorType,
      error_message: truncatedMessage,
      agent_id: options?.agentId,
      session_duration_ms: options?.sessionDurationMs,
      message_count: options?.messageCount,
    });

    console.log('📊 Analytics:', {
      type: 'provider_error',
      provider,
      model: options?.model,
      errorType,
      message: truncatedMessage,
    });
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
      agentId?: string;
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
      agent_id: options.agentId,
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
    agentId?: string;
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
      agent_id: options.agentId,
      message_length: options.messageLength,
      has_attachment: options.hasAttachment ? 1 : 0,
      attachment_type: options.attachmentType,
      response_time_ms: options.responseTimeMs,
    });
  }

  /**
   * Track agent usage for agent-specific metrics.
   * Sends 'agent_usage' events to GA4.
   */
  trackAgentUsage(options: {
    agentId: string;
    agentName?: string;
    provider?: string;
    model?: string;
    action: 'created' | 'started' | 'stopped' | 'deleted' | 'configured';
    toolCount?: number;
    mcpServerCount?: number;
  }) {
    if (!this.isEnabled) return;

    this.sendToGtag('agent_usage', {
      agent_id: options.agentId,
      agent_name: options.agentName,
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
      agentId?: string;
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
      agent_id: options?.agentId,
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
      agentId?: string;
      errorMessage?: string;
    }
  ) {
    if (!this.isEnabled) return;

    this.sendToGtag('mcp_server', {
      action,
      server_name: options?.serverName,
      tool_count: options?.toolCount,
      agent_id: options?.agentId,
      error_message: options?.errorMessage?.slice(0, 100),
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
      agentId?: string;
      errorMessage?: string;
    }
  ) {
    if (!this.isEnabled) return;

    this.sendToGtag('remote_access', {
      action,
      tunnel_provider: options?.tunnelProvider,
      agent_id: options?.agentId,
      error_message: options?.errorMessage?.slice(0, 100),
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
