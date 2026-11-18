import type { TeamEnrollmentProposal } from '@aglit-ai/crypto/remote-client-enrollment';
import { managementDocument } from '../../../../shared-ui/src/management/index';
import { appStyle, navigationStyle, teamLayoutStyle } from './styles';

/** Rendered only after the public API has authenticated the session. */
export function teamManagementShell(nonce: string): string {
  return managementDocument(nonce, {
    title: 'Aglit Teams', favicon: 'teams',
    headingHtml: '<span id="team-title">All Teams</span>',
    descriptionHtml: '',
    refreshHtml: '',
    initialStatus: 'Loading teams…',
    bodyClass: 'access-page',
    bodyHtml: '<a id="team-back" class="team-back-control" href="#" hidden><span aria-hidden="true">←</span> Back to all teams</a><div id="teams"></div>',
    style: appStyle + navigationStyle + teamLayoutStyle,
    script: '',
  });
}

export type TeamSecuritySnapshot = { action:'team_security'; teamId:string; deviceId:string; requireTwoFactor:boolean; revision:number;
  pending:null|{requestId:string;requireTwoFactor:boolean;acknowledged:number;total:number;phase:'prepare'|'commit'};proposal:TeamEnrollmentProposal };
