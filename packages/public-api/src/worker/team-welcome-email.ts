import type { TeamDefinition } from './team-access-catalog';
import type { TeamMember } from './team-access-state';
import {
  renderAglitTaskEmail,
  markdownToAglitEmailText,
} from '@aglit-ai/types/task-email-template';
const safeName = (name: string) => name.replace(/[\r\n]/g, ' ').slice(0, 120);
const escapeMarkdown = (value: string) => value.replace(/[\\`*_{}\[\]()<>!#]/g, '\\$&');
const base64 = (value: string) => {
  const bytes = new TextEncoder().encode(value);
  let result = '';
  for (const byte of bytes) result += String.fromCharCode(byte);
  return btoa(result);
};
export function buildTeamWelcomeEmail(
  team: TeamDefinition,
  member: Pick<TeamMember, 'email'> & Partial<Omit<TeamMember, 'email'>>,
  acceptUrl: string,
  senderEmail = team.managerEmail,
  allowReplies = true
) {
  const inviterName = safeName(member.inviterName?.trim() ?? '');
  const inviter = escapeMarkdown(inviterName && !inviterName.includes('@') ? inviterName : 'A team administrator');
  const teamName = escapeMarkdown(team.teamName);
  const headline = `Join ${safeName(team.teamName)} on Aglit`;
  const action = 'Review invitation';
  const markdown = [
    `**${inviter}** invited you to join **${teamName}**.`,
    'Sign in with the email address that received this invitation. You can review the team before you join.',
    'The first time you connect to a team computer, ask a team member for the one-time code shown on that computer.',
  ].join('\n\n');
  const subject = headline;
  const html = renderAglitTaskEmail(markdown, {
    kind: 'invitation',
    agentName: 'Aglit',
    subject,
    headline,
    auditUrl: acceptUrl,
    auditLabel: action,
    replyToEmail: allowReplies ? team.managerEmail : undefined,
    allowReplies,
  });
  const footer = allowReplies ? `Reply to: ${team.managerEmail}` : 'This mailbox does not accept replies.';
  const text = `${markdownToAglitEmailText(markdown)}\n\n${action}: ${acceptUrl}\n\n${footer}`;
  const boundary = `aglit-invite-${crypto.randomUUID()}`;
  const raw = [
    `From: =?UTF-8?B?${base64('Aglit')}?= <${senderEmail}>`,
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
