/**
 * Liquid Glass preview flag.
 *
 * A material-only restyle of the existing Console chrome (header, composer,
 * menus, dialogs, asset cards, badges). It never changes layout. It stays off
 * by default until it is approved as the default appearance.
 *
 *   ?glass=1  turns the preview on and remembers it in this browser/WebView.
 *   ?glass=0  turns it off and forgets it.
 *
 * The flag is a single `data-aglit-glass="on"` attribute on <html>; every rule
 * in liquid-glass.css is scoped under it.
 */
const STORAGE_KEY = 'aglit.preview.liquidGlass';
const ON_VALUES = new Set(['1', 'on', 'true', 'yes']);
const OFF_VALUES = new Set(['0', 'off', 'false', 'no']);

function readStored(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeStored(enabled: boolean): void {
  try {
    if (enabled) window.localStorage.setItem(STORAGE_KEY, '1');
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be unavailable (private mode, blocked site data); the URL flag still applies.
  }
}

export function resolveLiquidGlassPreview(search: string): boolean {
  let requested: string | null = null;
  try {
    requested = new URLSearchParams(search).get('glass');
  } catch {
    requested = null;
  }
  const normalized = requested?.trim().toLowerCase() ?? '';
  if (ON_VALUES.has(normalized)) {
    writeStored(true);
    return true;
  }
  if (OFF_VALUES.has(normalized)) {
    writeStored(false);
    return false;
  }
  return readStored();
}

export function installLiquidGlassPreview(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const root = document.documentElement;
  if (resolveLiquidGlassPreview(window.location.search)) {
    root.setAttribute('data-aglit-glass', 'on');
  } else {
    root.removeAttribute('data-aglit-glass');
  }
}
