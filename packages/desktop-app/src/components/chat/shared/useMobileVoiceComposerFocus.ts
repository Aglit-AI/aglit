import { useEffect, type RefObject } from 'react';

/** Release the text keyboard when microphone capture becomes active. */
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
    const input = inputRef.current;
    if (input === document.activeElement || input?.contains(document.activeElement)) input?.blur();
    bridge.postMessage(JSON.stringify({ type: 'mobileNewChatKeyboardDismiss' }));
  }, [active, inputRef]);
}
