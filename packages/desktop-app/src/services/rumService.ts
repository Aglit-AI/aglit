/**
 * Simple RUM Service - tracks IPC calls as pseudo page views for Cloudflare Web Analytics
 */

export interface RumEvent {
  type: 'ipc_to_rest';
  url: string;
  method: string;
  ipcChannel: string;
  duration: number;
  success: boolean;
  statusCode: number;
  errorMessage?: string | null;
  timestamp: number;
}

export class RumService {
  private static instance: RumService;

  private constructor() {
    console.log('📊 RUM Service initialized - using pseudo page views');
  }

  static getInstance(): RumService {
    if (!RumService.instance) {
      RumService.instance = new RumService();
    }
    return RumService.instance;
  }

  /**
   * Track IPC call as pseudo page view for Cloudflare Web Analytics
   */
  trackIPCCall(event: RumEvent) {
    console.log(`📊 RUM: ${event.method} ${event.url} (${event.duration}ms, ${event.statusCode})`);

    // Simple approach: trigger a pseudo page navigation that Cloudflare Web Analytics will capture
    this.triggerPseudoPageView(event);
  }

  private triggerPseudoPageView(event: RumEvent) {
    try {
      // Method 1: Use History API to create pseudo navigation
      // This will show up in Web Analytics as a page view
      const originalPath = window.location.pathname;
      const pseudoPath = `${event.url}?ipc=${event.ipcChannel}&duration=${event.duration}&status=${event.statusCode}`;

      // Push pseudo state (won't actually navigate)
      history.pushState(
        {
          ipc: true,
          channel: event.ipcChannel,
          duration: event.duration,
          statusCode: event.statusCode
        },
        `IPC ${event.method} ${event.ipcChannel}`,
        pseudoPath
      );

      // Immediately restore original path
      setTimeout(() => {
        history.replaceState(null, '', originalPath);
      }, 10);

    } catch (error) {
      console.debug('History API not available, using performance marks');
      this.fallbackTracking(event);
    }
  }

  private fallbackTracking(event: RumEvent) {
    // Fallback: Performance marks (will show in browser DevTools)
    try {
      if (typeof performance.mark === 'function') {
        performance.mark(`IPC_${event.method}_${event.ipcChannel}`, {
          detail: {
            url: event.url,
            duration: event.duration,
            statusCode: event.statusCode,
            success: event.success
          }
        });
      }
    } catch (error) {
      console.debug('Performance API not available');
    }
  }

  /**
   * Track custom frontend events
   */
  trackCustomEvent(name: string, data: Record<string, any>) {
    console.log('📊 Custom Event:', name, data);

    // Create a pseudo page view for custom events too
    try {
      const originalPath = window.location.pathname;
      const pseudoPath = `/analytics/event/${name}?${new URLSearchParams(data).toString()}`;

      history.pushState({ customEvent: name, data }, `Event: ${name}`, pseudoPath);
      setTimeout(() => history.replaceState(null, '', originalPath), 10);
    } catch (error) {
      console.debug('Could not track custom event as page view');
    }
  }
}

// Initialize singleton
export const rumService = RumService.getInstance();