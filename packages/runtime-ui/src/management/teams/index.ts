import { managementDocument } from '../../../../shared-ui/src/management/index';
import { appStyle, navigationStyle, teamSecurityNoteStyle } from './styles';
import { customerHostStore } from '@aglit-ai/host-setup-shared/customer-host-store';

/** Rendered only after the public API has authenticated the session. */
export function teamManagementShell(nonce: string): string {
  return managementDocument(nonce, {
    title: 'Aglit Teams', favicon: 'teams', breadcrumbs: true,
    headingHtml: '<a id="team-back" href="#" hidden>All Teams</a><span id="team-breadcrumb-separator" class="breadcrumb-separator" aria-hidden="true" hidden>/</span><span id="team-title" aria-current="page">All Teams</span>',
    descriptionHtml: 'Review team access and manage invitations where authorized.',
    refreshHtml: '<button id="refresh" type="button">Refresh</button>',
    bodyClass: 'access-page', bodyHtml: `<aside class="team-security-note"><p>For shared teams, we recommend using a VM with the <a href="${customerHostStore('mac').storeUrl}" target="_blank" rel="noopener noreferrer">macOS app</a> or <a href="${customerHostStore('windows').storeUrl}" target="_blank" rel="noopener noreferrer">Windows app</a>.</p><p>Revoking team access does not remove malicious scripts, files, or other changes already stored on a device.</p><p>The security-code setting is shared with Anywhere Access. Change it in user settings on the original desktop or Host, with local OS authentication.</p></aside><div id="teams"></div>`, style: appStyle + navigationStyle + teamSecurityNoteStyle,
    script: '',
  });
}
