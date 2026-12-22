import type { components, operations } from '@aglit-ai/types/generated/public-api-types';
import { managementComponents } from '../../../../shared-ui/src/management';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';
import { teamUi } from '../../edition';
import { beginTopLoading } from '../ui/top-loading-bar';

type Team = components['schemas']['TeamManagementTeam'];
type OwnSession = operations['get_api_users_me_sessions']['responses'][200]['content']['application/json']['sessions'][number];
type Scope = 'mine' | 'everyone';

const describeTimes = (session: { createdAt?: string; lastActivityAt?: string }) =>
  [session.createdAt && 'Signed in ' + new Date(session.createdAt).toLocaleString(),
    session.lastActivityAt && 'Last active ' + new Date(session.lastActivityAt).toLocaleString()].filter(Boolean).join(' · ');
const describe = (session: { app?: string; platform?: string; approximateLocation?: string }) =>
  [session.app, session.platform, session.approximateLocation].filter(Boolean).join(' · ');

/**
 * Everyone manages their own sign-ins here. With the team edition, administrators see active sign-ins for accepted members and can switch to their own sessions for sign-out;
 * the server re-checks administrator authority on each read and never returns session ids.
 */
export function mountTeamSessions(host: HTMLElement, team: Team, signal: AbortSignal) {
  const { element: el, append, confirmDialog } = managementComponents(host);
  const client = createDesktopPublicApiClient();
  const heading = el('div', undefined, 'team-roster-heading');
  const title = el('h3', 'Sessions');
  const refresh = el('button', 'Refresh'); refresh.type = 'button';
  append(heading, title, refresh);
  append(host, heading);
  const memberSessions = team.canManage ? teamUi()?.memberSessions : undefined;
  let scope: Scope = memberSessions ? 'everyone' : 'mine';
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
  if (memberSessions) append(host, toggle);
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
    if (times) append(text, el('small', times));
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
    status.textContent = sessions.length ? `${sessions.length} active ${sessions.length === 1 ? 'sign-in' : 'sign-ins'}.` : 'No active sessions found.';
    for (const session of sessions) {
      const name = session.deviceName || session.app || 'Unknown device';
      append(list, row(name, [describe(session), session.ipAddress].filter(Boolean).join(' · '),
        describeTimes(session),
        session.current ? 'This device' : undefined,
        session.current ? undefined : button('Sign out', () => signOut({ targetSessionId: session.sessionId }, name))));
    }
  };

  const render = async (message?: string) => {
    const request = ++generation;
    for (const entry of scopeButtons) {
      entry.button.setAttribute('aria-checked', String(entry.value === scope));
      entry.button.tabIndex = entry.value === scope ? 0 : -1;
    }
    list.replaceChildren(); actions.replaceChildren();
    status.textContent = 'Loading sessions…';
    refresh.disabled = true;
    const endLoading = beginTopLoading(signal);
    try {
      if (scope === 'everyone' && memberSessions) {
        const view = await memberSessions(client, host, team, signal, { row, describe, describeTimes });
        if (request !== generation) return;
        status.textContent = view.summary;
        append(list, ...view.groups);
      } else await renderMine(request);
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
