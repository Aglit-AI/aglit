/** Shared native/WebView backing from the existing mobile chat shell. */
export const MOBILE_WEB_SURFACE_BACKGROUND = '#f3f4f7';
export const MOBILE_WEB_SURFACE_CSS = `
  html.aglit-mobile-webview-embed,
  html.aglit-mobile-webview-embed body {
    background: ${MOBILE_WEB_SURFACE_BACKGROUND} !important;
  }
  html.aglit-mobile-webview-embed [role="listbox"] {
    background: #fff !important;
    color: #171717 !important;
    border-color: #e5e5e5 !important;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.12) !important;
  }
  html.aglit-mobile-webview-embed [role="option"] {
    background: transparent !important;
    color: #171717 !important;
    box-shadow: none !important;
  }
  html.aglit-mobile-webview-embed [role="option"][aria-selected="true"],
  html.aglit-mobile-webview-embed [role="option"]:hover {
    background: #f5f5f5 !important;
  }
  html.aglit-mobile-webview-embed [role="option"] svg {
    color: #737373 !important;
  }
  html.aglit-stream-fullscreen-active,
  body.aglit-stream-fullscreen-active,
  body.aglit-stream-fullscreen-active #root {
    background: #000 !important;
  }
`;
