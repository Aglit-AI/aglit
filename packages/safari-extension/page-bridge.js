(function () {
  if (window.__aglitSafariBridgeInstalled) {
    return;
  }
  window.__aglitSafariBridgeInstalled = true;

  const NETWORK_EVENT = 'aglit-safari:network';
  const NETWORK_TEST_FINISHED_EVENT = 'aglit-safari:network-test-finished';
  const RUN_NETWORK_TEST_EVENT = 'aglit-safari:run-network-test';

  function dispatchNetworkEvent(detail) {
    window.dispatchEvent(
      new CustomEvent(NETWORK_EVENT, {
        detail: {
          ...detail,
          url: typeof detail?.url === 'string' ? detail.url : String(detail?.url || ''),
          observedAt: new Date().toISOString(),
          pageVisibilityState: document.visibilityState,
          pageHasFocus: document.hasFocus(),
        },
      })
    );
  }

  const originalFetch = window.fetch.bind(window);
  window.fetch = async function patchedFetch(input, init) {
    const url = typeof input === 'string' ? input : input?.url || '';
    const method = (init && init.method) || (typeof input === 'object' && input?.method) || 'GET';
    dispatchNetworkEvent({
      kind: 'fetch:start',
      method,
      url,
    });

    try {
      const response = await originalFetch(input, init);
      dispatchNetworkEvent({
        kind: 'fetch:complete',
        method,
        url: response.url || url,
        status: response.status,
        ok: response.ok,
      });
      return response;
    } catch (error) {
      dispatchNetworkEvent({
        kind: 'fetch:error',
        method,
        url,
        error: error?.message || String(error),
      });
      throw error;
    }
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function patchedOpen(method, url) {
    this.__aglitSafariMethod = method || 'GET';
    this.__aglitSafariUrl = url || '';
    return originalOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function patchedSend(body) {
    dispatchNetworkEvent({
      kind: 'xhr:start',
      method: this.__aglitSafariMethod || 'GET',
      url: this.__aglitSafariUrl || '',
    });

    this.addEventListener('load', () => {
      dispatchNetworkEvent({
        kind: 'xhr:complete',
        method: this.__aglitSafariMethod || 'GET',
        url: this.responseURL || this.__aglitSafariUrl || '',
        status: this.status,
        ok: this.status >= 200 && this.status < 400,
      });
    });

    this.addEventListener('error', () => {
      dispatchNetworkEvent({
        kind: 'xhr:error',
        method: this.__aglitSafariMethod || 'GET',
        url: this.responseURL || this.__aglitSafariUrl || '',
      });
    });

    return originalSend.call(this, body);
  };

  window.addEventListener(RUN_NETWORK_TEST_EVENT, async event => {
    const requestId = event.detail?.requestId || `req_${Date.now()}`;
    const baseUrl = new URL(window.location.href);
    baseUrl.searchParams.set('aglitSafariFetch', requestId);
    baseUrl.searchParams.set('t', String(Date.now()));

    const xhrUrl = new URL(window.location.href);
    xhrUrl.searchParams.set('aglitSafariXhr', requestId);
    xhrUrl.searchParams.set('t', String(Date.now() + 1));

    const result = {
      requestId,
      fetchOk: false,
      xhrStatus: null,
      errors: [],
    };

    try {
      const response = await window.fetch(baseUrl.toString(), {
        method: 'GET',
        cache: 'no-store',
      });
      result.fetchOk = response.ok;
      result.fetchStatus = response.status;
    } catch (error) {
      result.errors.push(error?.message || String(error));
    }

    try {
      const xhrStatus = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', xhrUrl.toString(), true);
        xhr.onload = () => resolve(xhr.status);
        xhr.onerror = () => reject(new Error('XHR failed'));
        xhr.send();
      });
      result.xhrStatus = xhrStatus;
    } catch (error) {
      result.errors.push(error?.message || String(error));
    }

    window.dispatchEvent(
      new CustomEvent(NETWORK_TEST_FINISHED_EVENT, {
        detail: result,
      })
    );
  });
})();
