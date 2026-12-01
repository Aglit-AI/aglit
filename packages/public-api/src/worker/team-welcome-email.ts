import { getAppBaseUrl } from './remote-access/http-security';
import type { TeamDefinition } from './team-access-catalog';
import type { TeamMember } from './team-access-state';
import {
  renderAglitTaskEmail,
  markdownToAglitEmailText,
} from '@aglit-ai/types/task-email-template';
const safeName = (name: string) => name.replace(/[\r\n]/g, ' ').slice(0, 120);
const escapeMarkdown = (value: string) => value.replace(/[\\`*_{}\[\]()<>!#]/g, '\\$&');
const IOS_APP_STORE_URL = 'https://apps.apple.com/us/app/aglit-ai/id6754395814';
const ANDROID_PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=ai.aglit.mobile';
const base64 = (value: string) => {
  const bytes = new TextEncoder().encode(value);
  let result = '';
  for (const byte of bytes) result += String.fromCharCode(byte);
  return btoa(result);
};
export function buildTeamWelcomeEmail(
  team: TeamDefinition,
  member: Pick<TeamMember, 'email'> & Partial<Omit<TeamMember, 'email'>>,
  environment?: string,
  senderEmail = team.managerEmail,
  allowReplies = true,
  configuredAppOrigin?: string
) {
  const inviter = escapeMarkdown(safeName(member.inviterName || member.invitedBy || 'A team administrator'));
  const teamName = escapeMarkdown(team.teamName);
  const replyInstructions = allowReplies
    ? 'Questions about this invitation? Reply to this email.'
    : 'This mailbox does not accept replies.';
  const markdown = `${inviter} invited you to join **${teamName}** on Aglit.\n\nSelect **Accept invitation**, then sign in with the email address that received this invitation. You can review the team before accepting. No work starts on a team computer until you accept.\n\nTo access the team, you’ll also need a one-time access code. Ask a team member who has access to one of the team’s devices to share the code displayed there.\n\n${replyInstructions}\n\nGet the Aglit app: [iPhone](${IOS_APP_STORE_URL}) or [Android](${ANDROID_PLAY_STORE_URL}).`;
  const subject = `You’re invited to join ${safeName(team.teamName)} on Aglit`;
  // Use the configured worker environment, never a caller-supplied Origin or Host.
  const appOrigin = configuredAppOrigin || getAppBaseUrl({ ENVIRONMENT: environment?.trim().toLowerCase() });
  const acceptUrl = new URL(
    '/invitations/' + encodeURIComponent(team.teamId),
    appOrigin
  ).toString();
  const html = renderAglitTaskEmail(markdown, {
    agentName: team.teamName,
    subject,
    headline: `Join ${team.teamName} on Aglit`,
    auditUrl: acceptUrl,
    auditLabel: 'Accept invitation',
    replyToEmail: allowReplies ? team.managerEmail : undefined,
    allowReplies,
  });
  const text = `${markdownToAglitEmailText(markdown)}\n\nAccept invitation: ${acceptUrl}${allowReplies ? `\nReply to: ${team.managerEmail}` : ''}`;
  const boundary = `aglit-invite-${crypto.randomUUID()}`;
  const raw = [
    `From: =?UTF-8?B?${base64(team.teamName)}?= <${senderEmail}>`,
    ...(allowReplies ? [`Reply-To: ${team.managerEmail}`] : []),
    `To: ${member.email}`,
    `Subject: =?UTF-8?B?${base64(subject)}?=`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64(text),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64(html),
    `--${boundary}--`,
    '',
  ].join('\r\n');
  return { html, text, raw, subject };
}
