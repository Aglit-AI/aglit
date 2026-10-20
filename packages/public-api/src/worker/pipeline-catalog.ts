import type { components } from '@aglit-ai/types/generated/public-api-types';
import type { PipelinePageRoute } from '@aglit-ai/pipeline-app/ui';
import { name as mobilePackage } from '../../../mobile-app/package.json';
import { name as publicApiPackage } from '../../package.json';
import { name as webPackage } from '../../../web-app/package.json';
import { name as desktopPackage } from '../../../desktop-app/package.json';
import { name as hostPackage } from '../../../host-app/package.json';
import { name as teamPackage } from '../../../team-app/package.json';
import { name as pipelinePackage } from '../../../pipeline-app/package.json';
import { name as modelProxyPackage } from '../../../model-proxy-service/package.json';
const packageName = (name: string) => name.slice(name.lastIndexOf('/') + 1);
/** Resource ownership is distinct from device cohorts; pending adapters never grant deploy authority. */
export const pipelineFlows: components['schemas']['PipelineFlow'][] = [
  {id:'model-proxy',name:packageName(modelProxyPackage),packages:[{packageName:modelProxyPackage}],resources:[
    {id:'model-proxy',name:'Model proxy · Mike',stage:'production',provider:'Mike · models.aglit.ai',integration:'resource-runner',url:'https://models.aglit.ai/health',note:'Build the selected revision on the native release runner, start an isolated Mike candidate, verify signed inference, then promote the existing tunnel origin. Existing accounts and processes are preserved.'},
  ]},
  { id:'mobile', name:packageName(mobilePackage), packages:[{packageName:mobilePackage}], resources:[
    {id:'testflight',name:'TestFlight build',stage:'canary',provider:'App Store Connect',integration:'resource-runner',note:'Automatic releases submit for review and publish after Apple approval. This manual action keeps publication manual; both mobile transitions apply.'},
    {id:'android-internal',name:'Android internal build',stage:'canary',provider:'Google Play',integration:'shared-release',note:'Internal testing uses the same signed bundle and release job as Google Play production.'},
    {id:'app-store',name:'App Store',stage:'production',provider:'App Store Connect',integration:'shared-release',note:'Review uses staging’s signed build. Automatic releases publish after Apple approval; manual releases wait for publication.'},
    {id:'google-play',name:'Google Play',stage:'production',provider:'Google Play',integration:'resource-runner',note:'One signed bundle → internal and production tracks in one Play edit; both release gates apply.'},
  ]},
  {id:'public-api',name:packageName(publicApiPackage),packages:[{packageName:publicApiPackage},{packageName:pipelinePackage},{packageName:teamPackage}],resources:[
    {id:'public-worker',name:'aglit-public-api',stage:'production',provider:'Cloudflare Workers',integration:'resource-runner',note:'Committed revision → production Pipeline and public API → verified deployed asset hashes. The default package deployment publishes directly to production.',url:'https://console.aglit.ai'},
  ]},
  {id:'web',name:packageName(webPackage),packages:[{packageName:webPackage}],resources:[
    {id:'website',name:'aglit.ai',stage:'production',provider:'Cloudflare Pages · aglit-home',integration:'resource-runner',note:'Website build → direct production Pages deployment.',url:'https://aglit.ai'},
    {id:'web-app',name:'app.aglit.ai',stage:'production',provider:'Cloudflare Pages · aglit-app',integration:'resource-runner',note:'Web app build → direct production Pages deployment.',url:'https://app.aglit.ai'},
  ]},
  {id:'desktop',name:packageName(desktopPackage),packages:[{packageName:desktopPackage,deploymentTarget:'guest-desktop'},{packageName:hostPackage,deploymentTarget:'host-controller'}],resources:[
    {id:'squad',name:'Aglit Squad',stage:'canary',provider:'Managed devices',integration:'desktop-runner',note:'Sealed candidate → registered Squad devices.'},
    {id:'managed-teams',name:'Managed teams',stage:'production',provider:'Managed devices · Production teams',integration:'desktop-runner',note:'Promote the same candidate to Support & Demo Squad and Family Assistant after Squad validation.'},
    {id:'desktop-download',name:'Legacy desktop installers',stage:'production',provider:'Manual compatibility release',integration:'pending',url:'https://github.com/Aglit-AI/desktop-app-release/releases',note:'Standalone legacy installers remain a manual compatibility surface. Current customer Mac and Windows apps use Customer downloads; Linux customer delivery is unsupported.'},
  ]},
];

/** Short README-derived package introductions; display metadata only. */
const packageSummaries:Record<string,string>={
  'model-proxy-service':'Small device-hosted proxy for provider-compatible model endpoints.',
  'mobile-app':'A lightweight mobile client that keeps the Aglit web experience, sign-in and agent controls in sync.',
  'public-api':'The shared public API Worker for authentication, remote access and external API routes.',
  'pipeline-app':'Managed-device configuration, workspace resources and release operations.',
  'team-app':'Team administration, invitations and permissions for accepted team admins.',
  'web-app':'The Aglit marketing website and authenticated web application.',
  'desktop-app':'The desktop assistant runtime for AI, browser automation and local tools.',
  'host-app':'The native controller that sets up, displays and maintains the local virtual computer.',
};

/** Closed shell paths only; API and authorization routes keep their namespace. */
function nativeReleasePlan(name: string): PipelinePageRoute['nativeRelease'] {
  if (name !== desktopPackage && name !== hostPackage) return undefined;
  const repository = 'https://github.com/Aglit-AI/' + packageName(name) + '-release';
  return { platforms: ['Mac', 'Windows'], canaryUrl: repository + '-canary', productionUrl: repository, stages: [
    { id: 'canary', label: 'Canary release', description: 'Publish the built packages to the canary GitHub repository.' },
    { id: 'verify-canary', label: 'Aglit team workflows', description: 'Verify the Aglit team received the update and its runtime and tools work.' },
    { id: 'default', label: 'Production release', description: 'Publish the verified packages to the production GitHub repository.' },
    { id: 'verify-production', label: 'Production workflows', description: 'Verify production demo devices received the update and run successfully.' },
  ] };
}
/** Hosted IDs identify package verification stages; retired device workflows remain display metadata. */
export function pipelineWorkflowDefinitions(name: string) {
  if ([publicApiPackage, pipelinePackage, teamPackage, webPackage, modelProxyPackage].some(value => packageName(value) === name)) {
    return [{id:'verify-production',name:'Production verification'}];
  }
  const definitions = [{id:'feature',name:'Feature acceptance'},{id:'host',name:'Host to VM control'},
    {id:'sanity',name:'Runtime sanity check'},{id:'maintenance',name:'Device cleanup'},{id:'gates',name:'Release gates'}];
  const selected = definitions.filter(value => name === 'desktop-app' || name === 'host-app' && value.id !== 'feature' || name !== 'desktop-app' && name !== 'host-app' && ['sanity','gates'].includes(value.id));
  if (name === 'mobile-app') selected.push({id:'app-store-review',name:'Check App Store approval'},{id:'google-play-review',name:'Check Google Play approval'});
  return selected;
}
const mobileRelease: NonNullable<PipelinePageRoute['mobileRelease']> = {platforms:[
  {id:'ios',name:'iOS',stagingStage:'testflight',productionStage:'production',stagingResource:'testflight',productionResource:'app-store'},
  {id:'android',name:'Android',stagingStage:'internal',productionStage:'production',stagingResource:'android-internal',productionResource:'google-play'},
]};
export const pipelinePageRoutes: PipelinePageRoute[]=pipelineFlows.flatMap(flow=>(flow.packages??[]).map((pkg,index)=>{const name=pkg.pageName??packageName(pkg.packageName),releasePackageName=pkg.deploymentTarget?pkg.packageName:flow.packages?.[0]?.packageName;return {name,description:packageSummaries[name]??'',releasePackageName,nativeRelease:nativeReleasePlan(releasePackageName??''),...(name==='mobile-app'?{mobileRelease}:{}),workflowDefinitions:pipelineWorkflowDefinitions(name),...(![desktopPackage,hostPackage].includes(pkg.packageName)?{releaseResources:flow.resources.map(({id,name,stage,provider,integration,url})=>({id,name,stage,provider,integration,...(id==='testflight'?{deployStage:'testflight'}:id==='android-internal'?{deployStage:'internal'}:id==='app-store'||id==='google-play'?{deployStage:'production'}:flow.id!=='mobile'&&stage==='production'?{deployStage:'default'}:{}),...(url?{url}:{})}))}:{}),path:'/'+name,aliases:[...(index===0&&flow.id!==name?['/'+flow.id]:[]),...(name===packageName(hostPackage)?['/downloads']:[])]};}));
export function canonicalPipelinePagePath(path:string):string|null {
  if(path==='/'||path==='/pipeline')return '/';
  const normalized=path.endsWith('/')?path.slice(0,-1):path;
  return pipelinePageRoutes.find(page=>page.path===normalized||page.aliases.includes(normalized))?.path??null;
}

/** Public Pipeline pages have one origin; APIs retain their existing auth boundary. */
export function pipelinePageRedirect(url:URL,method:string):string|null {
  if(!['GET','HEAD'].includes(method)||!(url.hostname==='aglit.ai'||url.hostname.endsWith('.aglit.ai')))return null;
  const path=url.pathname.replace(/\/$/,'')||'/';
  const legacy=path==='/pipeline'||path==='/pipeline/login'?'/':path.startsWith('/pipeline/')?canonicalPipelinePagePath(path.slice('/pipeline'.length)):null;
  const canonical=legacy??(url.hostname==='pipelines.aglit.ai'?canonicalPipelinePagePath(url.pathname):null);
  if(canonical===null||url.origin==='https://pipelines.aglit.ai'&&url.pathname===canonical)return null;
  const target=new URL(canonical,'https://pipelines.aglit.ai');target.search=url.search;return target.href;
}
