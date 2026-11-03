import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client';
import { managementComponents, managementDocument } from '../../../../shared-ui/src/management/index';
import { teamManagementBrowser } from './browser';
import { appStyle, navigationStyle, teamSecurityNoteStyle } from './styles';
import { customerHostStore } from '../../../../host-setup-shared/src/contracts/customer-host-store.cjs';

/** Rendered only after the public API has authenticated the session. */
export function teamManagementShell(nonce: string): string {
  const spec = GENERATED_PUBLIC_API_ROUTE_SPECS['/team/access'];
  const routes = { access: (spec.target === 'api' ? '/api' : '') + spec.pathTemplate };
  return managementDocument(nonce, {
    title: 'Aglit Teams', favicon: 'teams', breadcrumbs: true,
    headingHtml: '<a id="team-back" href="#" hidden>All Teams</a><span id="team-breadcrumb-separator" class="breadcrumb-separator" aria-hidden="true" hidden>/</span><span id="team-title" aria-current="page">All Teams</span>',
    descriptionHtml: 'Review team access and manage invitations where authorized.',
    refreshHtml: '<a id="team-console" href="https://console.aglit.ai">Open Console</a><button id="refresh" type="button">Refresh</button>',
    bodyClass: 'access-page', bodyHtml: `<aside class="team-security-note"><p>For shared teams, we recommend using a VM with the <a href="${customerHostStore('mac').storeUrl}" target="_blank" rel="noopener noreferrer">macOS app</a> or <a href="${customerHostStore('windows').storeUrl}" target="_blank" rel="noopener noreferrer">Windows app</a>.</p><p>Revoking team access does not remove malicious scripts, files, or other changes already stored on a device.</p><p>The security-code setting is shared with Anywhere Access. Change it in user settings on the original desktop or Host, with local OS authentication.</p></aside><div id="teams"></div>`, style: appStyle + navigationStyle + teamSecurityNoteStyle,
    script: `window.teamManagementRoutes=${JSON.stringify(routes)};const __name=(target,value)=>Object.defineProperty(target,'name',{value,configurable:true});const components=(${managementComponents.toString()});const render=(${teamManagementBrowser.toString()});let pending=false;async function refresh(){if(pending)return;pending=true;document.getElementById('refresh').disabled=true;const status=document.getElementById('sync-state');status.textContent='Loading...';try{await render(components);status.textContent='Updated '+new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});}catch(error){document.getElementById('message').textContent=error instanceof Error?error.message:'Unable to read team access';status.textContent='Refresh to retry';}finally{pending=false;document.getElementById('refresh').disabled=false;}}document.getElementById('refresh').onclick=()=>{document.getElementById('message').textContent='';void refresh();};window.addEventListener('hashchange',()=>{void refresh();});void refresh();`,
  });
}
