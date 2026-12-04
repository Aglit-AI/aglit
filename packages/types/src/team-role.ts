export const TEAM_ROLES = ['team_admin', 'operator', 'delegator', 'viewer'] as const;
export type TeamRole = typeof TEAM_ROLES[number];
export type RestrictedTeamRole = Extract<TeamRole, 'delegator' | 'viewer'>;

export const isTeamRole = (value: unknown): value is TeamRole =>
  typeof value === 'string' && TEAM_ROLES.some(role => role === value);

export const isRestrictedTeamRole = (value: unknown): value is RestrictedTeamRole =>
  value === 'delegator' || value === 'viewer';
