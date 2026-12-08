import type { RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import { executeTool } from '../hooks/useToolsAPI';
import { getRemoteDeviceId } from '../config/api';
import { loadRegisteredDeviceFingerprint } from '../stores/remoteDeviceInventory';
export type { TeamSecuritySnapshot } from '../management/teams/index';
import type { TeamSecuritySnapshot } from '../management/teams/index';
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

type TeamAdmissionResult = { action: 'team_admission'; deviceId: string; issuerDeviceId: string; issuerFingerprint: string;
  joinerNotified: boolean; peersNotified: number; peersTotal: number };
/** The team owner asks one approved team computer to sign this computer into the roster.
 * The joining computer still trusts nothing until someone approves it on its own screen. */
export async function admitTeamComputer(team: { teamId: string; managerDeviceId?: string | null; agents: { deviceId: string; name?: string }[] },
  deviceId: string): Promise<string> {
  const fingerprint = await loadRegisteredDeviceFingerprint(deviceId);
  if (!fingerprint) throw Error('This computer’s key isn’t available yet. Refresh Teams and try again.');
  const issuers = [...new Set([...(team.managerDeviceId ? [team.managerDeviceId] : []), ...team.agents.map(agent => agent.deviceId)])]
    .filter(id => id !== deviceId).slice(0, 3);
  if (!issuers.length) throw Error('Another computer in this team must admit it.');
  let failure = '';
  for (const issuer of issuers) {
    const result = await executeTool({ toolName: 'p1_employee', deviceId: issuer, args: { action: 'admit_team_computer',
      team_id: team.teamId, device_id: deviceId, public_key_fingerprint: fingerprint }, persistExecution: false,
      x_aglit_ai_tool_reason: 'Sign this computer into the team roster' });
    const data = result.data as TeamAdmissionResult | undefined;
    if (result.success && !result.isError && data?.action === 'team_admission' && data.deviceId === deviceId) {
      const issuerName = team.agents.find(agent => agent.deviceId === data.issuerDeviceId)?.name || data.issuerDeviceId;
      const peers = data.peersTotal ? ` ${data.peersNotified} of ${data.peersTotal} other team computers updated; the rest update when they come online.` : '';
      return (data.joinerNotified
        ? `On that computer’s screen, approve “Join” from ${issuerName}, key fingerprint ${data.issuerFingerprint}.`
        : `${issuerName} signed it in; the approval appears on that computer’s screen when it comes online (key fingerprint ${data.issuerFingerprint}).`) + peers;
    }
    failure = result.error || failure;
  }
  throw Error(failure || 'No team computer could admit it right now.');
}
