/** Native chrome for this signed host window, including setup and offline fallback. */
export const CUSTOMER_HOST_WINDOW_CSS = `
html.aglit-native-host-window .aglit-new-chat-main-shell,
html.aglit-native-host-window .aglit-tasks-surface > div:has(> .aglit-remote-workspace-header) {
  padding-top: 0;
}

html.aglit-native-host-window .aglit-remote-workspace-header {
  min-height: 56px;
  -webkit-app-region: drag;
}

html.aglit-native-host-darwin .aglit-remote-workspace-header {
  padding-left: 72px;
}

html.aglit-native-host-win32 .aglit-remote-workspace-header {
  padding-left: env(titlebar-area-x, 0px);
  padding-right: max(144px, calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw)));
}

html.aglit-native-host-window .aglit-remote-workspace-header :is(a, button, input, select, [role='button'], .aglit-remote-workspace-selector, .aglit-remote-workspace-actions) {
  -webkit-app-region: no-drag;
}

/* Setup, sign-in and recovery use the same background beneath the native controls. */
html.aglit-native-host-window body:not(:has(.aglit-new-chat-surface, .aglit-remote-workspace-header))::before {
  content: '';
  position: fixed;
  inset: 0 0 auto;
  height: 56px;
  -webkit-app-region: drag;
  z-index: 100;
}

html.aglit-native-host-window body:not(:has(.aglit-new-chat-surface, .aglit-remote-workspace-header)) > #root {
  padding-top: 56px;
}
`;
