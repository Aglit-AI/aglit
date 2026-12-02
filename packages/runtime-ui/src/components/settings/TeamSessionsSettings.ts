import type { components, operations } from '@aglit-ai/types/generated/public-api-types';
import { managementComponents } from '../../../../shared-ui/src/management';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';
import { beginTopLoading } from '../ui/top-loading-bar';

type Team = components['schemas']['TeamManagementTeam'];
type OwnSession = operations['get_api_users_me_sessions']['responses'][200]['content']['application/json']['sessions'][number];
type MemberSessions = operations['team_sessions']['responses'][200]['content']['application/json']['members'][number];
type Scope = 'mine' | 'everyone';
export type LoadTeamSessions = (team: Team, signal: AbortSignal) => Promise<{ members?: MemberSessions[] }>;

const when = (value: string) => {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toLocaleString() : 'Unknown';
};
const describe = (session: { app?: string; platform?: string; approximateLocation?: string }) =>
  [session.app, session.platform, session.approximateLocation].filter(Boolean).join(' · ');

/**
 * Team Sessions tab. Everyone starts on their own sign-ins (which they can sign out).
 * Accepted administrators can switch to a read-only view of every accepted member's sign-ins;
 * the server re-checks administrator authority on each read and never returns session ids.
 */
export function mountTeamSessions(host: HTMLElement, team: Team, signal: AbortSignal, loadTeamSessions: LoadTeamSessions) {
  const { element: el, append, confirmDialog } = managementComponents(host);
  const client = createDesktopPublicApiClient();
  const heading = el('div', undefined, 'team-roster-heading');
  const title = el('h3', 'Sessions');
  const refresh = el('button', 'Refresh'); refresh.type = 'button';
  append(heading, title, refresh);
  append(host, heading);
  let scope: Scope = 'mine';
  const toggle = el('div', undefined, 'team-session-scope');
  toggle.setAttribute('role', 'radiogroup');
  toggle.setAttribute('aria-label', 'Whose sessions to show');
  const scopeButtons = (['mine', 'everyone'] as const).map(value => {
    const button = el('button', value === 'mine' ? 'Mine' : 'Everyone');
    button.type = 'button';
    button.setAttribute('role', 'radio');
    button.onclick = () => { if (scope !== value) { scope = value; void render(); } };
    append(toggle, button);
    return { value, button };
  });
  toggle.onkeydown = event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    scope = scope === 'mine' ? 'everyone' : 'mine';
    void render().then(() => scopeButtons.find(entry => entry.value === scope)?.button.focus());
  };
  if (team.canManage) append(host, toggle);
  const status = el('p', undefined, 'muted'); status.setAttribute('role', 'status');
  const actions = el('div', undefined, 'team-pool-actions');
  const list = el('ul', undefined, 'team-folder-list team-session-list');
  append(host, status, actions, list);
  let generation = 0;

  const signOut = async (selection: { scope: 'others' } | { targetSessionId: string }, label: string) => {
    const detail = el('p', 'scope' in selection
      ? 'This signs out your other sessions, including ones not listed. This device stays signed in.'
      : `This signs out ${label}.`);
    if (!await confirmDialog('scope' in selection ? 'Sign out other sessions?' : 'Sign out this session?', detail, 'Sign out')) return;
    const result = await client.invoke('/users/me/sessions/logout', selection,
      { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
    if (!result.success) throw Error('Session sign-out unavailable');
    await render('scope' in selection ? 'Other sessions signed out.' : 'Session signed out.');
  };
  const button = (label: string, run: () => Promise<void>) => {
    const node = el('button', label); node.type = 'button';
    node.onclick = async () => {
      node.disabled = true;
      try { await run(); }
      catch { if (!signal.aborted) status.textContent = 'Couldn’t sign out. Try again.'; }
      finally { node.disabled = false; }
    };
    return node;
  };
  const row = (name: string, detail: string, times: string, badge?: string, control?: HTMLElement) => {
    const item = el('li'), text = el('div');
    const strong = el('strong', name);
    append(text, strong);
    if (badge) append(text, ' ', el('span', badge, 'team-session-badge'));
    if (detail) append(text, el('small', detail));
    append(text, el('small', times));
    append(item, text);
    if (control) append(item, control);
    return item;
  };

  const renderMine = async (request: number) => {
    const result = await client.invoke('/users/me/sessions', {}, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
    if (request !== generation) return;
    if (!Array.isArray(result.sessions)) throw Error('Session inventory unavailable');
    const sessions = result.sessions as OwnSession[];
    if (result.bulkSignOutAvailable === true)
      append(actions, button('Sign out all other sessions', () => signOut({ scope: 'others' }, 'your other sessions')));
    const count = sessions.length ? `${sessions.length} active ${sessions.length === 1 ? 'sign-in' : 'sign-ins'}.` : 'No sign-ins have been observed yet.';
    status.textContent = `${count} Older sign-ins appear after they reconnect if we can identify them.`;
    for (const session of sessions) {
      const name = session.deviceName || session.app || 'Unknown device';
      append(list, row(name, [describe(session), session.ipAddress].filter(Boolean).join(' · '),
        `Signed in ${when(session.createdAt)} · Last active ${when(session.lastActivityAt)}`,
        session.current ? 'This device' : undefined,
        session.current ? undefined : button('Sign out', () => signOut({ targetSessionId: session.sessionId }, name))));
    }
  };

  const renderEveryone = async (request: number) => {
    const result = await loadTeamSessions(team, AbortSignal.any([signal, AbortSignal.timeout(20000)]));
    if (request !== generation) return;
    const members = (result.members ?? []) as MemberSessions[];
    const total = members.reduce((sum, member) => sum + member.sessions.length, 0);
    const unavailable = members.filter(member => !member.available).length;
    status.textContent = `${total} active ${total === 1 ? 'sign-in' : 'sign-ins'} across ${members.length} ${members.length === 1 ? 'member' : 'members'}.` +
      (unavailable ? ` ${unavailable} could not be read.` : '') + ' Members sign out their own sessions.';
    for (const member of members) {
      const group = el('li', undefined, 'team-session-member');
      const label = el('strong', member.email);
      const sessions = el('ul', undefined, 'team-folder-list team-session-list');
      append(group, label, sessions);
      if (!member.available) append(sessions, el('li', 'Sign-ins unavailable right now.', 'muted'));
      else if (!member.sessions.length) append(sessions, el('li', 'Not signed in anywhere.', 'muted'));
      for (const session of member.sessions)
        append(sessions, row(session.deviceName || session.app || 'Unknown device', describe(session),
          `Signed in ${when(session.createdAt)} · Last active ${when(session.lastActivityAt)}`));
      append(list, group);
    }
  };

  const render = async (message?: string) => {
    const request = ++generation;
    for (const entry of scopeButtons) {
      entry.button.setAttribute('aria-checked', String(entry.value === scope));
      entry.button.tabIndex = entry.value === scope ? 0 : -1;
    }
    list.replaceChildren(); actions.replaceChildren();
    status.textContent = '';
    refresh.disabled = true;
    const endLoading = beginTopLoading(signal);
    try {
      await (scope === 'everyone' && team.canManage ? renderEveryone(request) : renderMine(request));
      if (message && request === generation) status.textContent = message + ' ' + status.textContent;
    } catch (error) {
      if (!signal.aborted && request === generation)
        status.textContent = (scope === 'everyone' ? 'Couldn’t load team sessions' : 'Couldn’t load your sessions') +
          (error instanceof Error && error.message ? `: ${error.message.slice(0, 160)}` : '') + '. Refresh to try again.';
    } finally {
      endLoading();
      if (request === generation) refresh.disabled = false;
    }
  };
  refresh.onclick = () => void render();
  void render();
}
