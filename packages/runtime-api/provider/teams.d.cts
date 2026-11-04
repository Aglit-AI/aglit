import type { components } from '@aglit-ai/types/generated/public-api-types';
type Snapshot = components['schemas']['TeamManagementSnapshot'];
type Team = components['schemas']['TeamManagementTeam'];
type Update = { action: 'invite' | 'resend_invitation' | 'retry_invitation' | 'revoke'; teamId: string; expectedRevision: number; email: string };
export declare function createTeamAccessClient(request: (body?: Update) => Promise<unknown>): {
  list(): Promise<Snapshot>;
  update(body: Update): Promise<Team>;
  invite(teamId: string, email: string): Promise<Team>;
};
import type { TeamEnrollmentProposal, RemoteClientEnrollment } from '@aglit-ai/types';
export type TeamEnrollmentProgress = { approvals: RemoteClientEnrollment[]; activated: string[]; requested?: string[] };
export declare function createTeamEnrollmentClient(adapter: {
  requestCode?(proposal: TeamEnrollmentProposal, deviceId: string): Promise<void>;
  approve(proposal: TeamEnrollmentProposal, deviceId: string, code: string): Promise<RemoteClientEnrollment>;
  activate?(proposal: TeamEnrollmentProposal, approvals: RemoteClientEnrollment[], deviceId: string): Promise<void>;
  save?(progress: TeamEnrollmentProgress): Promise<void>;
}): { enroll(proposal: TeamEnrollmentProposal, codes: string | Record<string, string>, progress?: TeamEnrollmentProgress):
  Promise<TeamEnrollmentProgress & { pending: { deviceId: string; reason: string }[]; complete: boolean }> };
