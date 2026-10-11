import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildNativeTeamInvitationUrl, parseTeamInvitationUrl } from './team-invitation-links';

test('new web, legacy email and native links select the same team', () => {
  for (const url of [
    'https://console.aglit.ai/invitations/demo-team',
    'https://console.aglit.ai/?team_invite=demo-team',
    'https://console.aglit.app/invitations/demo-team',
    buildNativeTeamInvitationUrl('demo-team'),
  ]) assert.equal(parseTeamInvitationUrl(url), 'demo-team');
});
test('untrusted origins, credentials, extra path segments and invalid team IDs are rejected', () => {
  for (const url of [
    'https://example.com/invitations/demo-team',
    'https://console.aglit.ai.example.com/?team_invite=demo-team',
    'http://console.aglit.ai/invitations/demo-team',
    'https://user:password@console.aglit.ai/invitations/demo-team',
    'https://console.aglit.ai:8443/invitations/demo-team',
    'https://console.aglit.ai/invitations/demo-team/other',
    'aglit-ai://invitations/demo-team/other',
    'aglit-ai://invitations/%2e%2e',
    'aglit-ai://chat?team_invite=demo-team',
    'https://console.aglit.ai/?team_invite=Demo',
    'not a URL',
  ]) assert.equal(parseTeamInvitationUrl(url), null, url);
});
test('routing links cannot select a recipient or role', () => {
  assert.equal(parseTeamInvitationUrl('aglit-ai://invitations/demo-team?email=other@example.com&role=team_admin'), 'demo-team');
  assert.throws(() => buildNativeTeamInvitationUrl('demo-team/other'));
});
