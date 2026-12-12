export const TEAM_ROLES = ['team_admin', 'operator', 'delegator', 'viewer'] as const;
export type TeamRole = typeof TEAM_ROLES[number];
// Keep the permission hierarchy independent of the order in the role picker.
const privileges: Record<TeamRole, number> = { viewer: 0, delegator: 1, operator: 2, team_admin: 3 };
export const isTeamRoleReduction = (previous: TeamRole, next: TeamRole): boolean =>
  privileges[next] < privileges[previous];

export const DEFAULT_INVITE_ROLE = 'operator' as const;
export const TEAM_LINK_ROLES = ['operator', 'delegator', 'viewer'] as const satisfies readonly TeamRole[];
export type TeamInviteLinkRole = typeof TEAM_LINK_ROLES[number];
export const isTeamInviteLinkRole = (value: unknown): value is TeamInviteLinkRole =>
  TEAM_LINK_ROLES.some(role => role === value);

export const teamRoleLabel: Record<TeamRole, string> = {
  team_admin: 'Admin', operator: 'Operator', delegator: 'Delegator', viewer: 'Viewer',
};

export const teamRoleDescription: Record<TeamRole, string> = {
  team_admin: 'Can control every computer on this team, use chats, invite people and change roles.',
  operator: 'Can control every computer on this team, use the terminal and send chat messages.',
  delegator: 'Can watch team desktops, read chats and send one opening message per new chat. No computer control.',
  viewer: 'Can watch team desktops and read chats. No computer control or messaging.',
};

export type RestrictedTeamRole = Extract<TeamRole, 'delegator' | 'viewer'>;

export const isTeamRole = (value: unknown): value is TeamRole =>
  typeof value === 'string' && TEAM_ROLES.some(role => role === value);

export const isRestrictedTeamRole = (value: unknown): value is RestrictedTeamRole =>
  value === 'delegator' || value === 'viewer';
