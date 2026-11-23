import palette from '../../types/src/appearance-palette.json';

/** Shared native/WebView backing from the existing mobile chat shell. */
export const MOBILE_WEB_SURFACE_BACKGROUND = palette.light.canvas;
export const MOBILE_WEB_SURFACE_CSS = `
  html.aglit-mobile-webview-embed,
  html.aglit-mobile-webview-embed body {
    background: var(--aglit-color-canvas, ${MOBILE_WEB_SURFACE_BACKGROUND}) !important;
  }
  html.aglit-mobile-webview-embed [role="listbox"] {
    background: var(--aglit-surface, #fff) !important;
    color: var(--aglit-ink, #171717) !important;
    border-color: var(--aglit-divider, #e5e5e5) !important;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.12) !important;
  }
  html.aglit-mobile-webview-embed [role="option"] {
    background: transparent !important;
    color: var(--aglit-ink, #171717) !important;
    box-shadow: none !important;
  }
  html.aglit-mobile-webview-embed [role="option"][aria-selected="true"],
  html.aglit-mobile-webview-embed [role="option"]:hover {
    background: var(--aglit-surface-raised, #f5f5f5) !important;
  }
  html.aglit-mobile-webview-embed [role="option"] svg {
    color: var(--aglit-muted-ink, #737373) !important;
  }
  html.aglit-stream-fullscreen-active,
  body.aglit-stream-fullscreen-active,
  body.aglit-stream-fullscreen-active #root {
    background: #000 !important;
  }
`;
