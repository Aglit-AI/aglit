import { isHostedEnvironmentAppHostname } from './local-dev-origins';

export function isTeamInvitationUuid(value: string): boolean {
  return /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
}

/** Accept the bare slugs used by previously delivered invitation emails. */
export function isTeamInvitationId(value: string): boolean {
  return /^[a-z0-9-]{1,80}$/.test(value);
}

/** Invitation identifiers select a team; they never grant access or choose the recipient. */
export function parseTeamInvitationUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.port) return null;
    const native = ['aglit-ai:', 'aglit-ai-dev:'].includes(url.protocol) && url.hostname === 'invitations';
    const web = url.protocol === 'https:' &&
      (['console.aglit.ai', 'console.aglit.app'].includes(url.hostname) ||
        isHostedEnvironmentAppHostname(url.hostname));
    if (!native && !web) return null;
    const path = native ? url.pathname : url.pathname.replace(/^\/invitations(?=\/)/, '');
    const teamId = web && url.pathname === '/'
      ? url.searchParams.get('team_invite')
      : (native || url.pathname.startsWith('/invitations/'))
        ? decodeURIComponent(path.slice(1))
        : null;
    return teamId && isTeamInvitationId(teamId) ? teamId : null;
  } catch {
    return null;
  }
}

export function buildTeamInvitationUrl(origin: string, invitationId: string): string {
  if (!isTeamInvitationUuid(invitationId)) throw new Error('Invalid invitation UUID');
  return new URL('/invitations/' + invitationId, origin).href;
}

export function buildNativeTeamInvitationUrl(teamId: string): string {
  if (!isTeamInvitationId(teamId)) throw new Error('Invalid team invitation');
  return `aglit-ai://invitations/${encodeURIComponent(teamId)}`;
}
