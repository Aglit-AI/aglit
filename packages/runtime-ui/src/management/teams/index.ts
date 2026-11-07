import { managementDocument } from '../../../../shared-ui/src/management/index';
import { appStyle, navigationStyle, teamSecurityNoteStyle, teamLayoutStyle } from './styles';
import { customerHostStore } from '@aglit-ai/host-setup-shared/customer-host-store';

/** Rendered only after the public API has authenticated the session. */
export function teamManagementShell(nonce: string): string {
  return managementDocument(nonce, {
    title: 'Aglit Teams', favicon: 'teams', breadcrumbs: true,
    headingHtml: '<a id="team-back" href="#" hidden>All Teams</a><span id="team-breadcrumb-separator" class="breadcrumb-separator" aria-hidden="true" hidden>/</span><span id="team-title" aria-current="page">All Teams</span>',
    descriptionHtml: 'Manage access to your human teammate and AI employees.',
    refreshHtml: '<button id="refresh" type="button">Refresh</button>',
    bodyClass: 'access-page', bodyHtml: `<div id="teams"></div><aside class="team-security-note"><p>For shared teams, we recommend using a VM with the <a href="${customerHostStore('mac').storeUrl}" target="_blank" rel="noopener noreferrer">macOS app</a> or <a href="${customerHostStore('windows').storeUrl}" target="_blank" rel="noopener noreferrer">Windows app</a>.</p><p>Revoking team access does not remove malicious scripts, files, or other changes already stored on a device.</p><p>Anywhere Access and team connections require a one-time access code displayed on a team device. This requirement cannot be disabled.</p></aside>`, style: appStyle + navigationStyle + teamSecurityNoteStyle + teamLayoutStyle,
    script: '',
  });
}
