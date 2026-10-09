import { act, renderHook } from '@testing-library/react';

import {
  BROWSER_AUTOMATION_ACTIVITY_EVENT,
  BROWSER_AUTOMATION_ACTIVITY_LEASE_MS,
  useDocumentVisibility,
} from './useDocumentVisibility';

const setVisibilityState = (value: DocumentVisibilityState): void => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value,
  });
};

describe('useDocumentVisibility', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    document.getElementById('__aglit_action_indicator_root__')?.remove();
    setVisibilityState('visible');
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it('makes hidden tabs dormant and resumes them on visibility change', () => {
    setVisibilityState('hidden');
    const { result } = renderHook(() => useDocumentVisibility());

    expect(result.current).toBe(false);

    act(() => {
      setVisibilityState('visible');
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(result.current).toBe(true);
  });

  it('refreshes visibility when a cached page is restored', () => {
    setVisibilityState('hidden');
    const { result } = renderHook(() => useDocumentVisibility());

    act(() => {
      setVisibilityState('visible');
      window.dispatchEvent(new Event('pageshow'));
    });

    expect(result.current).toBe(true);
  });

  it('keeps an actively automated background tab mounted for a bounded lease', () => {
    setVisibilityState('hidden');
    const { result } = renderHook(() => useDocumentVisibility());

    expect(result.current).toBe(false);

    act(() => {
      window.dispatchEvent(new Event(BROWSER_AUTOMATION_ACTIVITY_EVENT));
    });
    expect(result.current).toBe(true);

    act(() => {
      jest.advanceTimersByTime(BROWSER_AUTOMATION_ACTIVITY_LEASE_MS);
    });
    expect(result.current).toBe(false);
  });

  it('detects the browser control indicator in a hidden tab', async () => {
    setVisibilityState('hidden');
    const { result } = renderHook(() => useDocumentVisibility());

    await act(async () => {
      const indicator = document.createElement('div');
      indicator.id = '__aglit_action_indicator_root__';
      indicator.classList.add('aglit-action-indicator-visible');
      document.body.appendChild(indicator);
      await Promise.resolve();
    });

    expect(result.current).toBe(true);
  });

  it('expires a stale indicator lease despite unrelated page rendering', async () => {
    setVisibilityState('hidden');
    const { result, unmount } = renderHook(() => useDocumentVisibility());
    await act(async () => {
      const indicator = document.createElement('div');
      indicator.id = '__aglit_action_indicator_root__';
      indicator.classList.add('aglit-action-indicator-visible');
      document.body.appendChild(indicator);
      await Promise.resolve();
    });
    expect(result.current).toBe(true);
    act(() => jest.advanceTimersByTime(BROWSER_AUTOMATION_ACTIVITY_LEASE_MS - 1));
    await act(async () => {
      const message = document.createElement('div');
      message.textContent = 'Employee progress';
      document.body.appendChild(message);
      await Promise.resolve();
      message.remove();
    });
    act(() => jest.advanceTimersByTime(1));
    expect(result.current).toBe(false);
    act(() => window.dispatchEvent(new Event(BROWSER_AUTOMATION_ACTIVITY_EVENT)));
    expect(result.current).toBe(true);
    unmount();
  });
});

it('follows native background and active state even when WKWebView stays visible', () => {
  setVisibilityState('visible');
  const { result, unmount } = renderHook(() => useDocumentVisibility());
  act(() => {
    (window as any).__AGLIT_MOBILE_APP_STATE__ = 'background';
    window.dispatchEvent(new Event('aglitMobileAppStateChange'));
  });
  expect(result.current).toBe(false);
  act(() => {
    setVisibilityState('hidden'); // WKWebView can also retain stale hidden state on resume.
    (window as any).__AGLIT_MOBILE_APP_STATE__ = 'active';
    window.dispatchEvent(new Event('aglitMobileAppStateChange'));
  });
  expect(result.current).toBe(true);
  unmount();
  delete (window as any).__AGLIT_MOBILE_APP_STATE__;
  setVisibilityState('visible');
});
