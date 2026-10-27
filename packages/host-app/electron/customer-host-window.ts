import type {BrowserWindowConstructorOptions} from 'electron';

/** Keep local development and installed Hosts on the same compact native shell. */
export function customerHostWindowOptions(platform:NodeJS.Platform):BrowserWindowConstructorOptions {
  return {width:platform==='darwin'?1000:780,height:platform==='darwin'?800:620,titleBarStyle:'hidden',autoHideMenuBar:true,backgroundColor:'#ffffff',
    ...(platform==='darwin'?{trafficLightPosition:{x:16,y:8}}:{titleBarOverlay:{color:'#ffffff',symbolColor:'#171717',height:32}})};
}

/** Native chrome for this signed host window, including setup and offline fallback. */
const windowsHostWindowCss = `
html.aglit-native-host-window .aglit-new-chat-main-shell:has(> .aglit-remote-workspace-header),
html.aglit-native-host-window .aglit-tasks-surface > div:has(> .aglit-remote-workspace-header) {
  padding-top: 32px;
  -webkit-app-region: drag;
}

/* The shell's empty margins and main's top gap remain draggable. Content,
 * overlays and desktop input retain their own pointer/keyboard interaction. */
html.aglit-native-host-window :is(.aglit-new-chat-main-shell, .aglit-tasks-surface > div):has(> .aglit-remote-workspace-header) > :not(header, main),
html.aglit-native-host-window :is(.aglit-new-chat-main-shell, .aglit-tasks-surface > div):has(> .aglit-remote-workspace-header) > main > * {
  -webkit-app-region: no-drag;
}

html.aglit-native-host-window :is(.aglit-new-chat-main-shell, .aglit-tasks-surface > div):has(> .aglit-remote-workspace-header) > main {
  -webkit-app-region: drag;
}

html.aglit-native-host-window .aglit-new-chat-surface:has(.aglit-remote-workspace-header) {
  background: #ffffff !important;
}

html.aglit-native-host-window .aglit-remote-workspace-header {
  min-height: 56px;
  background: #ffffff;
  -webkit-app-region: drag;
}

html.aglit-native-host-window .aglit-remote-workspace-header :is(a, button, input, textarea, select, summary, [role='button'], [role='dialog'], [role='menu'], [role='listbox'], [contenteditable='true']) {
  -webkit-app-region: no-drag;
}

/* Content uses the full header width below the separate native control row. */
html.aglit-native-host-window .aglit-remote-workspace-header {
  padding-left: 0;
  padding-right: 0;
}

/* Setup, sign-in and recovery use the same background beneath the native controls. */
html.aglit-native-host-window body::before {
  content: '';
  position: fixed;
  inset: 0 0 auto;
  height: 32px;
  background: #ffffff;
  -webkit-app-region: drag;
  z-index: 100;
}

html.aglit-native-host-window body:not(:has(.aglit-new-chat-surface, .aglit-remote-workspace-header)) > #root {
  padding-top: 32px;
}
html.aglit-native-host-window body:not(:has(.aglit-new-chat-surface, .aglit-remote-workspace-header)) > #root > .min-h-screen,
html.aglit-native-host-window body:not(:has(.aglit-new-chat-surface, .aglit-remote-workspace-header)) > #root > div > main.min-h-screen {
  min-height: calc(100dvh - 32px);
}
`;

// Keep content below native controls so the logo and selector stay left aligned.
export const CUSTOMER_HOST_WINDOW_CSS = process.platform==='win32'?windowsHostWindowCss:`
html.aglit-native-host-window .aglit-new-chat-main-shell:has(> .aglit-remote-workspace-header),
html.aglit-native-host-window .aglit-tasks-surface > div:has(> .aglit-remote-workspace-header) {
  padding-top: 32px;
  -webkit-app-region: drag;
}

/* The shell's empty margins and main's top gap remain draggable. Content,
 * overlays and desktop input retain their own pointer/keyboard interaction. */
html.aglit-native-host-window :is(.aglit-new-chat-main-shell, .aglit-tasks-surface > div):has(> .aglit-remote-workspace-header) > :not(header, main),
html.aglit-native-host-window :is(.aglit-new-chat-main-shell, .aglit-tasks-surface > div):has(> .aglit-remote-workspace-header) > main > * {
  -webkit-app-region: no-drag;
}

html.aglit-native-host-window :is(.aglit-new-chat-main-shell, .aglit-tasks-surface > div):has(> .aglit-remote-workspace-header) > main {
  -webkit-app-region: drag;
}

html.aglit-native-host-window .aglit-new-chat-surface:has(.aglit-remote-workspace-header) {
  background: #ffffff !important;
}

html.aglit-native-host-window .aglit-remote-workspace-header {
  min-height: 56px;
  background: #ffffff;
  -webkit-app-region: drag;
}

html.aglit-native-host-darwin .aglit-remote-workspace-header {
  padding-left: 0;
}

html.aglit-native-host-win32 .aglit-remote-workspace-header {
  padding-left: env(titlebar-area-x, 0px);
  padding-right: max(144px, calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw)));
}

html.aglit-native-host-window .aglit-remote-workspace-header :is(a, button, input, textarea, select, summary, [role='button'], [role='dialog'], [role='menu'], [role='listbox'], [contenteditable='true']) {
  -webkit-app-region: no-drag;
}

/* Setup, sign-in and recovery use the same background beneath the native controls. */
html.aglit-native-host-window body:not(:has(.aglit-new-chat-surface, .aglit-remote-workspace-header))::before {
  content: '';
  position: fixed;
  inset: 0 0 auto;
  height: 64px;
  background: #ffffff;
  -webkit-app-region: drag;
  z-index: 100;
}

html.aglit-native-host-window body:not(:has(.aglit-new-chat-surface, .aglit-remote-workspace-header)) > #root {
  padding-top: 64px;
}
`;
