const GA_MEASUREMENT_ID = 'G-9BD7CF7579';
const GA_SCRIPT_ID = 'aglit-ga-script';

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: any[]) => void;
  }
}

const isLocalhost = () => {
  if (typeof window === 'undefined') {
    return false;
  }
  const host = window.location.hostname || '';
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '[::1]' ||
    host.endsWith('.local')
  );
};

let initialized = false;

export const initAnalytics = (): boolean => {
  if (initialized) {
    return true;
  }

  if (typeof window === 'undefined') {
    return false;
  }

  const isDev =
    typeof import.meta !== 'undefined' &&
    typeof import.meta.env?.DEV === 'boolean' &&
    import.meta.env.DEV;

  if (isDev || isLocalhost()) {
    return false;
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
  initialized = true;
  return true;
};

export const trackPageView = (path?: string) => {
  if (!initAnalytics()) {
    return;
  }
  const pagePath =
    path ||
    (typeof window !== 'undefined'
      ? `${window.location.pathname}${window.location.search}`
      : '/');
  window.gtag?.('event', 'page_view', { page_path: pagePath });
};

export const trackEvent = (action: string, params?: Record<string, any>) => {
  if (!initAnalytics()) {
    return;
  }
  window.gtag?.('event', action, params ?? {});
};
