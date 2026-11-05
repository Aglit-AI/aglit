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
  const name = safeName(member.inviterName || member.invitedBy || 'Your team administrator');
  const introducer = `${escapeMarkdown(name)} (${escapeMarkdown(member.invitedBy || '')})`;
  const replyInstructions = allowReplies
    ? `Reply to this email and tell me what you’d like help with, or [email me directly](mailto:${team.managerEmail}). `
    : 'This mailbox does not accept replies. Sign in with the invited email address and review the team before accepting. No work starts on a team computer until you accept. ';
  const markdown = `Hi, my name is ${escapeMarkdown(team.managerName)}. ${introducer} has hired me to help with any tasks you might have.\n\nI can handle long-running projects, manage sprints, do recurring work, and proactively help with issues that come up.\n\n${replyInstructions}To work with me and the rest of ${escapeMarkdown(team.teamName)} in Aglit, click **Accept invitation**. You’ll accept using this email address. To access the team, you’ll also need a one-time access code displayed on one of the team’s devices. Ask a team member with access to that device for the code.\n\nGet the Aglit app: [iPhone](${IOS_APP_STORE_URL}) or [Android](${ANDROID_PLAY_STORE_URL}).`;
  const subject = `Meet ${safeName(team.managerName)}, your Aglit manager`;
  // Use the configured worker environment, never a caller-supplied Origin or Host.
  const appOrigin = configuredAppOrigin || getAppBaseUrl({ ENVIRONMENT: environment?.trim().toLowerCase() });
  const acceptUrl = new URL(
    '/invitations/' + encodeURIComponent(team.teamId),
    appOrigin
  ).toString();
  const html = renderAglitTaskEmail(markdown, {
    agentName: team.managerName,
    subject,
    headline: `Meet ${team.managerName}`,
    auditUrl: acceptUrl,
    auditLabel: 'Accept invitation',
    replyToEmail: allowReplies ? team.managerEmail : undefined,
    continueConversation: allowReplies,
    allowReplies,
  });
  const text = `${markdownToAglitEmailText(markdown)}\n\nAccept invitation: ${acceptUrl}${allowReplies ? `\nReply to: ${team.managerEmail}` : ''}`;
  const boundary = `aglit-invite-${crypto.randomUUID()}`;
  const raw = [
    `From: =?UTF-8?B?${base64(team.managerName)}?= <${senderEmail}>`,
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
