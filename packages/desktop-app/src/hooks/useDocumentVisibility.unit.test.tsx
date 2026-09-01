import { act, renderHook } from '@testing-library/react';

import { useDocumentVisibility } from './useDocumentVisibility';

const setVisibilityState = (value: DocumentVisibilityState): void => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value,
  });
};

describe('useDocumentVisibility', () => {
  afterEach(() => {
    setVisibilityState('visible');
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
});
