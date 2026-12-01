import { isHostedEnvironmentAppHostname } from './local-dev-origins';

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
        ? path.slice(1)
        : null;
    return teamId && /^[a-z0-9-]{1,80}$/.test(teamId) ? teamId : null;
  } catch {
    return null;
  }
}

export function buildNativeTeamInvitationUrl(teamId: string): string {
  if (!/^[a-z0-9-]{1,80}$/.test(teamId)) throw new Error('Invalid team invitation');
  return `aglit-ai://invitations/${teamId}`;
}
