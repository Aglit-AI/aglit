import type {BrowserWindow,BrowserWindowConstructorOptions,NativeTheme} from 'electron';

/** Dark canvas and text shared with the product's dark appearance. */
const DARK_CANVAS='#161617',DARK_TEXT='#ececf1';
const titleBarOverlay=(dark:boolean)=>({color:dark?DARK_CANVAS:'#ffffff',symbolColor:dark?DARK_TEXT:'#171717',height:32});

/** Keep local development and installed Hosts on the same compact native shell. */
export function customerHostWindowOptions(platform:NodeJS.Platform,dark=false):BrowserWindowConstructorOptions {
  return {width:platform==='darwin'?1000:780,height:platform==='darwin'?800:620,titleBarStyle:'hidden',autoHideMenuBar:true,backgroundColor:dark?DARK_CANVAS:'#ffffff',
    ...(platform==='darwin'?{trafficLightPosition:{x:16,y:8}}:{titleBarOverlay:titleBarOverlay(dark)})};
}

/** Keep the native window background and controls on the system appearance while it is open. */
export function followCustomerHostAppearance(window:BrowserWindow,theme:NativeTheme,platform:NodeJS.Platform):void {
  const apply=()=>{
    if(window.isDestroyed())return;
    window.setBackgroundColor(theme.shouldUseDarkColors?DARK_CANVAS:'#ffffff');
    if(platform==='win32')window.setTitleBarOverlay(titleBarOverlay(theme.shouldUseDarkColors));
  };
  theme.on('updated',apply);
  window.once('closed',()=>{theme.off('updated',apply);});
}

/** Setup and recovery screens are light-only utilities; the Host remaps them in dark appearance. */
// Product pages built before the marker class existed are matched by the shape of their full-window root.
const SETUP=':is(.aglit-host-setup-surface,body:not(:has(.aglit-new-chat-surface,.aglit-remote-workspace-header)) main.bg-white.text-neutral-950)';
const setupDarkRules:Array<[string,string]>=[
  ['','color-scheme:dark;color:'+DARK_TEXT+';--tw-ring-offset-color:'+DARK_CANVAS],
  ['.bg-white','background-color:'+DARK_CANVAS],
  ['.bg-neutral-50','background-color:#1e1e20'],
  ['.bg-\\[\\#f7f8fa\\]','background-color:#1e1e20'],
  ['.bg-neutral-950','background-color:#e7e7ea'],
  ['.bg-emerald-50','background-color:rgb(16 185 129 / .16)'],
  ['.text-neutral-950','color:'+DARK_TEXT],
  ['.text-\\[\\#182230\\]','color:'+DARK_TEXT],
  ['.text-neutral-700','color:#c9c9d0'],
  ['.text-\\[\\#344054\\]','color:#c9c9d0'],
  ['.text-neutral-600','color:#a8a8b0'],
  ['.text-\\[\\#475467\\]','color:#a8a8b0'],
  ['.text-neutral-500','color:#8e8e96'],
  ['.text-\\[\\#667085\\]','color:#8e8e96'],
  ['.text-neutral-400','color:#76767e'],
  ['.text-neutral-200','color:#343438'],
  ['.text-white','color:'+DARK_CANVAS],
  ['.text-red-700','color:#f87171'],
  ['.text-emerald-700','color:#6ee7b7'],
  ['.border-neutral-200','border-color:#343438'],
  ['.border-\\[\\#e4e7ec\\]','border-color:#343438'],
  ['.border-neutral-300','border-color:#45454d'],
  ['.border-neutral-600','border-color:#8e8e96'],
  ['.border-neutral-950','border-color:#e7e7ea'],
  ['.decoration-\\[\\#d0d5dd\\]','text-decoration-color:#4a4a50'],
  ['.accent-neutral-950','accent-color:#e7e7ea'],
  ['.hover\\:bg-neutral-50:hover','background-color:#28282b'],
  ['.hover\\:bg-neutral-100:hover','background-color:#28282b'],
  ['.hover\\:bg-neutral-800:hover','background-color:#ffffff'],
  ['.hover\\:border-neutral-800:hover','border-color:#ffffff'],
  ['.hover\\:border-neutral-200:hover','border-color:#343438'],
  ['.hover\\:text-neutral-950:hover','color:'+DARK_TEXT],
  ['.hover\\:decoration-\\[\\#344054\\]:hover','text-decoration-color:#c9c9d0'],
  ['.focus\\:bg-white:focus','background-color:'+DARK_CANVAS],
  ['.focus\\:border-neutral-400:focus','border-color:#5a5a63'],
  ['.focus\\:border-neutral-950:focus','border-color:#e7e7ea'],
  ['.focus\\:ring-neutral-100:focus','--tw-ring-color:#2e2e32'],
  ['.focus\\:ring-neutral-950:focus','--tw-ring-color:#e7e7ea'],
  ['.focus-visible\\:outline-neutral-950:focus-visible','outline-color:#e7e7ea'],
  // Provider marks include black-on-transparent artwork.
  ['[role="radio"] img','background-color:#ffffff;border-radius:22%'],
  ['.aglit-product-introduction','color:'+DARK_TEXT+';background:'+DARK_CANVAS],
  ['.aglit-product-introduction :is(.aglit-intro-title,.aglit-intro-features h2,.aglit-intro-platforms h2)','color:'+DARK_TEXT],
  ['.aglit-product-introduction :is(.aglit-intro-description,.aglit-intro-personal,.aglit-intro-features p,.aglit-intro-platforms p)','color:#a8a8b0'],
  ['.aglit-product-introduction .aglit-intro-button','border-color:#e7e7ea;background:#e7e7ea;color:'+DARK_CANVAS],
  ['.aglit-product-introduction .aglit-intro-button:hover','background:#ffffff'],
  ['.aglit-product-introduction :is(.aglit-intro-button,a):focus-visible','outline-color:#e7e7ea'],
  ['.aglit-product-introduction :is(.aglit-intro-image,.aglit-intro-features,.aglit-intro-platforms)','border-color:#343438'],
];
const darkRules=(root:string)=>[
  // The embedded product and the frame the Host draws around it share one canvas.
  root+'{--aglit-host-chrome:var(--aglit-color-canvas,'+DARK_CANVAS+');}',
  ...setupDarkRules.map(([target,declarations])=>{
    if(!target)return root+' '+SETUP+'{'+declarations+';}';
    // Utility classes sit on the surface or inside it; the introduction is always inside.
    const own=target.startsWith('.aglit-product-introduction')?'':root+' '+SETUP+target+',';
    return own+root+' '+SETUP+' '+target+'{'+declarations+';}';
  }),
].join('\n');
/** The product sets html.dark or html.light; the local setup page has neither and follows the system. */
const hostDarkAppearanceCss=`
${darkRules('html.dark.aglit-native-host-window')}
@media (prefers-color-scheme: dark) {
${darkRules('html.aglit-native-host-window:not(.light):not(.dark)')}
}
`;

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
  background: var(--aglit-host-chrome, #ffffff) !important;
}

html.aglit-native-host-window .aglit-remote-workspace-header {
  min-height: 56px;
  background: var(--aglit-host-chrome, #ffffff);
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
  background: var(--aglit-host-chrome, #ffffff);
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
${hostDarkAppearanceCss}`;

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
  background: var(--aglit-host-chrome, #ffffff) !important;
}

html.aglit-native-host-window .aglit-remote-workspace-header {
  min-height: 56px;
  background: var(--aglit-host-chrome, #ffffff);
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
  background: var(--aglit-host-chrome, #ffffff);
  -webkit-app-region: drag;
  z-index: 100;
}

html.aglit-native-host-window body:not(:has(.aglit-new-chat-surface, .aglit-remote-workspace-header)) > #root {
  padding-top: 64px;
}
${hostDarkAppearanceCss}`;
