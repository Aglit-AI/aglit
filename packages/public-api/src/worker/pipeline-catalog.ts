import type { components } from '@aglit-ai/types/generated/public-api-types';
/** Resource ownership is distinct from device cohorts; pending adapters never grant deploy authority. */
export const pipelineFlows: components['schemas']['PipelineFlow'][] = [
  { id:'mobile', name:'Mobile app', resources:[
    {id:'testflight',name:'TestFlight build',stage:'canary',provider:'App Store Connect',integration:'resource-runner',note:'Manual exact revision → signed archive → TestFlight upload; Apple processing and device acceptance remain separate.'},
    {id:'android-internal',name:'Android internal build',stage:'canary',provider:'Google Play',integration:'pending',note:'Signed Android build; release track must be configured.'},
    {id:'app-store',name:'App Store',stage:'production',provider:'App Store Connect',integration:'pending',note:'Review and publish the validated mobile release.'},
    {id:'google-play',name:'Google Play',stage:'production',provider:'Google Play',integration:'resource-runner',note:'Manual exact revision → signed bundle → existing production review submission.'},
  ]},
  {id:'public-api',name:'Public API',resources:[
    {id:'local-api',name:'Local public API',stage:'canary',provider:'Wrangler local',integration:'local',note:'Local development; no staging Worker assumed.'},
    {id:'public-worker',name:'aglit-public-api',stage:'production',provider:'Cloudflare Workers',integration:'resource-runner',note:'Manual exact revision → fresh hosted UI and Workers → verified deployed asset hashes.',url:'https://console.aglit.ai'},
  ]},
  {id:'web',name:'Web',resources:[
    {id:'local-console',name:'console.aglit.app',stage:'canary',provider:'Local development',integration:'local',note:'Local console stays local.',url:'https://console.aglit.app'},
    {id:'website',name:'aglit.ai',stage:'production',provider:'Cloudflare Pages · aglit-home',integration:'resource-runner',note:'Website build and Pages deployment.',url:'https://aglit.ai'},
    {id:'web-app',name:'app.aglit.ai',stage:'production',provider:'Cloudflare Pages · aglit-app',integration:'resource-runner',note:'Web app build and Pages deployment.',url:'https://app.aglit.ai'},
  ]},
  {id:'desktop',name:'Desktop app',resources:[
    {id:'squad',name:'Aglit Squad',stage:'canary',provider:'Managed devices',integration:'desktop-runner',note:'Sealed candidate → registered Squad devices.'},
    {id:'managed-teams',name:'Managed teams',stage:'production',provider:'Managed devices · Demo Team',integration:'desktop-runner',note:'Promote the same candidate after Squad validation.'},
    {id:'desktop-download',name:'Downloadable app',stage:'production',provider:'Public GitHub Releases',integration:'pending',url:'https://github.com/Aglit-AI/desktop-app-release/releases',note:'macOS, Windows and Linux installers. Publish verified, signed release assets to the public download repository.'},
  ]},
];
