import {
  __internal_resolveDedicatedMeshyWindowId,
  __internal_resolveMeshySessionWindowId,
} from './main.ts';

describe('Meshy dedicated window focus recovery', () => {
  test('prefers the explicit tabId returned by open_tab when available', () => {
    const resolved = __internal_resolveDedicatedMeshyWindowId({
      dedicatedWindowId: 'active-user-tab',
      createdTabId: 'new-background-tab',
      tabs: [
        { tabId: 'active-user-tab', url: 'https://example.com', active: true },
        { tabId: 'new-background-tab', url: 'about:blank', active: false },
      ],
    });
    expect(resolved).toBe('new-background-tab');
  });

  test('recovers to a non-active Meshy tab when open_tab returns an active non-Meshy tab', () => {
    const resolved = __internal_resolveDedicatedMeshyWindowId({
      dedicatedWindowId: 'active-user-tab',
      tabs: [
        { tabId: 'active-user-tab', url: 'https://example.com', active: true },
        { tabId: 'meshy-tab-2', url: 'https://app.meshy.ai/workspace', active: false },
      ],
    });
    expect(resolved).toBe('meshy-tab-2');
  });

  test('fails explicitly when hijacked active tab has no non-active Meshy fallback', () => {
    const resolved = __internal_resolveDedicatedMeshyWindowId({
      dedicatedWindowId: 'active-user-tab',
      tabs: [{ tabId: 'active-user-tab', url: 'https://example.com', active: true }],
    });
    expect(resolved).toBeNull();
  });

  test('keeps dedicated tab when active tab is already Meshy', () => {
    const resolved = __internal_resolveDedicatedMeshyWindowId({
      dedicatedWindowId: 'meshy-active',
      tabs: [{ tabId: 'meshy-active', url: 'https://app.meshy.ai/assets', active: true }],
    });
    expect(resolved).toBe('meshy-active');
  });

  test('recovers when browser provider returns numeric tab ids', () => {
    const resolved = __internal_resolveDedicatedMeshyWindowId({
      dedicatedWindowId: '10',
      tabs: [
        { tabId: 10, url: 'https://example.com', active: true },
        { tabId: 20, url: 'https://app.meshy.ai/workspace', active: false },
      ],
    });
    expect(resolved).toBe('20');
  });
});

describe('Meshy saved session window reuse', () => {
  test('does not reuse saved window when caller omits windowId', () => {
    const resolved = __internal_resolveMeshySessionWindowId({
      savedWindowId: 'saved-window',
      requestedWindowId: undefined,
      reuseWindowId: false,
    });
    expect(resolved).toBeUndefined();
  });

  test('does not trust arbitrary caller windowId without explicit saved match', () => {
    const resolved = __internal_resolveMeshySessionWindowId({
      savedWindowId: 'saved-window',
      requestedWindowId: 'caller-window',
      reuseWindowId: true,
    });
    expect(resolved).toBeUndefined();
  });
});
