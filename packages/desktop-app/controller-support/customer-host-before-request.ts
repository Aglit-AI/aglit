type BeforeRequestResponse = { cancel?: boolean; redirectURL?: string };

export function createCustomerHostBeforeRequest(options: {
  macStore: boolean;
  consoleOrigin: string;
  currentUrl(): string;
  selectedProduct(): { url: string } | undefined;
  productOrigin(): string | undefined;
  guestApiPort?: number;
}) {
  const macStore = options.macStore;
  return (details: { url: string }, callback: (response: BeforeRequestResponse) => void) => {
    try {
      const target = new URL(details.url);
      if (macStore && ['http:', 'https:'].includes(target.protocol)) {
        const host = target.hostname.replace(/\.$/, '');
        const google = ['googletagmanager.com', 'google-analytics.com', 'analytics.google.com']
          .some(root => host === root || host.endsWith('.' + root));
        const rum = target.pathname === '/cdn-cgi/rum' &&
          (host === 'cloudflareinsights.com' || target.origin === options.consoleOrigin);
        if (google || host === 'stats.g.doubleclick.net' || host === 'static.cloudflareinsights.com' || rum) {
          callback({ cancel: true }); return;
        }
      }
      const current = new URL(options.currentUrl());
      if (options.selectedProduct() && current.origin === options.productOrigin() && ['http:', 'ws:'].includes(target.protocol) && ['127.0.0.1', 'localhost'].includes(target.hostname) && [49117, 49217, options.guestApiPort].includes(Number(target.port))) {
        const redirect = new URL(options.selectedProduct()!.url); if (target.protocol === 'ws:') redirect.protocol = 'ws:'; redirect.pathname = target.pathname; redirect.search = target.search;
        if (redirect.href !== details.url) { callback({ redirectURL: redirect.href }); return; }
      }
      callback({});
    } catch { callback({}); }
  };
}
