/** Shared native/WebView backing from the existing mobile chat shell. */
export const MOBILE_WEB_SURFACE_BACKGROUND = '#f3f4f7';
export const MOBILE_WEB_SURFACE_CSS = `
  html.aglit-mobile-webview-embed,
  html.aglit-mobile-webview-embed body {
    background: ${MOBILE_WEB_SURFACE_BACKGROUND} !important;
  }
  html.aglit-stream-fullscreen-active,
  body.aglit-stream-fullscreen-active,
  body.aglit-stream-fullscreen-active #root {
    background: #000 !important;
  }
`;
