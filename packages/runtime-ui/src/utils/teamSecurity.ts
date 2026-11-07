import type { TeamEnrollmentProposal, RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import { executeTool } from '../hooks/useToolsAPI';
import { getRemoteDeviceId } from '../config/api';
export type TeamSecuritySnapshot = { action:'team_security'; teamId:string; deviceId:string; requireTwoFactor:boolean; revision:number;
  pending:null|{requestId:string;requireTwoFactor:boolean;acknowledged:number;total:number;phase:'prepare'|'commit'};proposal:TeamEnrollmentProposal };
function snapshot(value: unknown, teamId: string): TeamSecuritySnapshot {
  const result=value as TeamSecuritySnapshot;
  if (!result || result.action!=='team_security' || result.teamId!==teamId || typeof result.requireTwoFactor!=='boolean' || !Number.isSafeInteger(result.revision) || !result.deviceId || result.proposal?.teamId!==teamId)
    throw Error('Unable to confirm team security');
  return result;
}
export async function readTeamSecurity(teamId:string, devices:string[]):Promise<TeamSecuritySnapshot> {
  const selected=getRemoteDeviceId();
  const candidates=[...new Set([...(selected && devices.includes(selected)?[selected]:[]),...devices])];
  if(!candidates.length)throw Error('Connect a team device to manage its security.');
  // One explicit original target; never fan out new authentication challenges.
  const result=await executeTool({toolName:'p1_employee',deviceId:candidates[0],args:{action:'team_security_status',team_id:teamId},persistExecution:false,
    x_aglit_ai_tool_reason:'Read this team’s device 2FA policy'});
  if(!result.success||result.isError)throw Error(result.error||'Connect a team device to read its security.');
  return snapshot(result.data,teamId);
}
export async function applyTeamSecurityCertificate(certificate:RemoteClientEnrollment):Promise<TeamSecuritySnapshot> {
  const result=await executeTool({toolName:'p1_employee',deviceId:certificate.issuerDeviceId,args:{action:'apply_team_security',certificate},persistExecution:true,
    x_aglit_ai_tool_reason:'Apply the code-verified team 2FA request after every device acknowledges'});
  if(!result.success||result.isError||result.deferred)throw Error(result.error||'Approve the original security action, then check its status.');
  return snapshot(result.data,certificate.teamId);
}
