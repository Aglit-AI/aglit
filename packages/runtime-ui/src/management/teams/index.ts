import type { TeamEnrollmentProposal } from '@aglit-ai/crypto/remote-client-enrollment';
import { managementDocument } from '../../../../shared-ui/src/management/index';
import { appStyle, navigationStyle, teamLayoutStyle } from './styles';

/** Rendered only after the public API has authenticated the session. */
export function teamManagementShell(nonce: string): string {
  return managementDocument(nonce, {
    title: 'Aglit Teams', favicon: 'teams', breadcrumbs: true,
    headingHtml: '<a id="team-back" href="#" hidden>All Teams</a><span id="team-breadcrumb-separator" class="breadcrumb-separator" aria-hidden="true" hidden>/</span><span id="team-title" aria-current="page">All Teams</span>',
    descriptionHtml: 'Manage access to your human teammate and AI employees.',
    refreshHtml: '<button id="refresh" type="button">Refresh</button>',
    bodyClass: 'access-page', bodyHtml: '<div id="teams"></div>', style: appStyle + navigationStyle + teamLayoutStyle,
    script: '',
  });
}

export type TeamSecuritySnapshot = { action:'team_security'; teamId:string; deviceId:string; requireTwoFactor:boolean; revision:number;
  pending:null|{requestId:string;requireTwoFactor:boolean;acknowledged:number;total:number;phase:'prepare'|'commit'};proposal:TeamEnrollmentProposal };
