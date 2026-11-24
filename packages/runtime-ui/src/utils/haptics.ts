/**
 * Light haptic feedback for decision gestures.
 *
 * Android (Chrome and its WebView) supports navigator.vibrate. iOS WebKit has no
 * vibrate API, but toggling a native `switch` checkbox through its label plays the
 * system selection haptic (iOS 18+). The phone shell may also handle
 * `aglit:haptic` natively; older shells ignore unknown messages.
 */
export type HapticKind = 'selection' | 'success' | 'warning';

let iosSwitch: HTMLLabelElement | null = null;

const isAppleTouchDevice = () =>
  typeof navigator !== 'undefined' &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

function iosSelectionHaptic(): void {
  if (typeof document === 'undefined' || !document.body) return;
  if (!iosSwitch || !iosSwitch.isConnected) {
    const label = document.createElement('label');
    label.setAttribute('aria-hidden', 'true');
    label.style.cssText = 'position:fixed;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;left:-10px;top:-10px;';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    input.tabIndex = -1;
    label.appendChild(input);
    document.body.appendChild(label);
    iosSwitch = label;
  }
  iosSwitch.click();
}

export function playHaptic(kind: HapticKind = 'selection'): void {
  try {
    const bridge = (window as unknown as { ReactNativeWebView?: { postMessage(message: string): void } }).ReactNativeWebView;
    bridge?.postMessage(JSON.stringify({ type: 'aglit:haptic', kind }));
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function' && !isAppleTouchDevice()) {
      navigator.vibrate(kind === 'selection' ? 8 : kind === 'success' ? [12, 40, 18] : [20, 60, 20]);
      return;
    }
    if (isAppleTouchDevice()) {
      iosSelectionHaptic();
      if (kind !== 'selection') window.setTimeout(iosSelectionHaptic, 90);
    }
  } catch {
    // Haptics are best effort.
  }
}
