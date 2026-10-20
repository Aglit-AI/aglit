import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client/generated-routes';
import { managementComponents, managementDocument } from '@aglit-ai/shared-ui/management';
import { teamManagementBrowser } from './browser';
import { appStyle, navigationStyle } from './styles';

/** Rendered only after the public API has authenticated the session. */
export function teamManagementShell(nonce: string): string {
  const spec = GENERATED_PUBLIC_API_ROUTE_SPECS['/team/access'];
  const routes = { access: (spec.target === 'api' ? '/api' : '') + spec.pathTemplate };
  return managementDocument(nonce, {
    title: 'Aglit Teams', favicon: 'teams', breadcrumbs: true,
    headingHtml: '<a id="team-back" href="/" hidden>All Teams</a><span id="team-breadcrumb-separator" class="breadcrumb-separator" aria-hidden="true" hidden>/</span><span id="team-title" aria-current="page">All Teams</span>',
    descriptionHtml: 'Review team access and manage invitations where authorized.',
    refreshHtml: '<a id="team-console" href="https://console.aglit.ai">Open Console</a><button id="refresh" type="button">Refresh</button>',
    bodyClass: 'access-page', bodyHtml: '<div id="teams"></div>', style: appStyle + navigationStyle,
    script: `window.teamManagementRoutes=${JSON.stringify(routes)};const __name=(target,value)=>Object.defineProperty(target,'name',{value,configurable:true});const components=(${managementComponents.toString()});const render=(${teamManagementBrowser.toString()});let pending=false;async function refresh(){if(pending)return;pending=true;document.getElementById('refresh').disabled=true;const status=document.getElementById('sync-state');status.textContent='Loading...';try{await render(components);status.textContent='Updated '+new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});}catch(error){document.getElementById('message').textContent=error instanceof Error?error.message:'Unable to read team access';status.textContent='Refresh to retry';}finally{pending=false;document.getElementById('refresh').disabled=false;}}document.getElementById('refresh').onclick=()=>{document.getElementById('message').textContent='';void refresh();};window.addEventListener('hashchange',()=>{void refresh();});void refresh();`,
  });
}
