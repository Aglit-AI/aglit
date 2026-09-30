import { useEffect, type RefObject } from 'react';

/** Keep the native keyboard available when the new-chat composer becomes a voice chat. */
export function useMobileVoiceComposerFocus(
  inputRef: RefObject<HTMLDivElement | null>,
  active: boolean
): void {
  useEffect(() => {
    const bridge = (
      window as Window & {
        ReactNativeWebView?: { postMessage?: (message: string) => void };
      }
    ).ReactNativeWebView;
    if (!active || !bridge?.postMessage) return;
    const root = document.documentElement;
    const viewport = window.visualViewport;
    const updateViewport = () => {
      if (!viewport) return;
      root.dataset.aglitMobileVoiceViewport = 'true';
      root.style.setProperty(
        '--aglit-mobile-voice-viewport-height',
        `${Math.round(viewport.height)}px`
      );
    };
    updateViewport();
    viewport?.addEventListener('resize', updateViewport);
    viewport?.addEventListener('scroll', updateViewport);
    let lastRequest = 0;
    const focus = () => {
      const input = inputRef.current;
      if (!input || document.visibilityState === 'hidden') return;
      const bounds = input.getBoundingClientRect();
      if (!bounds.width || !bounds.height || input.closest('[inert], [aria-hidden="true"]')) return;
      // Dialogs and remote desktop keyboard controls retain their own focus.
      const top = document.elementFromPoint(
        bounds.left + bounds.width / 2,
        bounds.top + bounds.height / 2
      );
      if (top && !input.contains(top)) return;
      const current = document.activeElement as HTMLElement | null;
      if (
        current &&
        current !== input &&
        current !== document.body &&
        (current.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(current.tagName))
      )
        return;
      input.focus({ preventScroll: true });
      if (Date.now() - lastRequest < 500) return;
      lastRequest = Date.now();
      bridge.postMessage?.(JSON.stringify({ type: 'mobileNewChatKeyboardRequest' }));
    };
    focus();
    const retries = [150, 650, 1400].map(delay => window.setTimeout(focus, delay));
    inputRef.current?.addEventListener('blur', focus);
    return () => {
      retries.forEach(window.clearTimeout);
      viewport?.removeEventListener('resize', updateViewport);
      viewport?.removeEventListener('scroll', updateViewport);
      delete root.dataset.aglitMobileVoiceViewport;
      root.style.removeProperty('--aglit-mobile-voice-viewport-height');
      inputRef.current?.removeEventListener('blur', focus);
    };
  }, [active, inputRef]);
}
