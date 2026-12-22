// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import { teamRoleLabel, teamRoleDescription } from '@aglit-ai/types';
import { getAppBaseUrl } from '../../../../../packages/public-api/src/worker/remote-access/http-security';
import type { TeamDefinition } from '../../../../../packages/public-api/src/worker/team-access-catalog';
import type { TeamMember } from '../../../../../packages/public-api/src/worker/team-access-state';
import {
  renderAglitTaskEmail,
  type AglitTaskEmailTemplateOptions,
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
    ...(member.role ? [`**${teamRoleLabel[member.role]}** · ${teamRoleDescription[member.role]}`] : []),
    'Sign in with the email address that received this invitation. Review the current role before joining.',
    'If device verification is on, ask a team member for the one-time code when you connect.',
  ].join('\n\n');
  const subject = headline;
  const footer = allowReplies ? `Reply to: ${team.managerEmail}` : 'This mailbox does not accept replies.';
  return formatTeamWelcomeEmail(team, member.email, senderEmail, markdown, `\n\n${footer}`, {
    kind: 'invitation',
    agentName: 'Aglit',
    subject,
    headline,
    auditUrl: acceptUrl,
    auditLabel: action,
    replyToEmail: allowReplies ? team.managerEmail : undefined,
    allowReplies,
  });
}

/** Existing signed desktop delivery requests contain the original welcome text. */
export function buildLegacyTeamWelcomeEmail(
  team: TeamDefinition,
  member: Pick<TeamMember, 'email' | 'inviterName' | 'invitedBy'>,
  environment?: string
) {
  const inviter = escapeMarkdown(safeName(member.inviterName || member.invitedBy || 'A team administrator'));
  const teamName = escapeMarkdown(team.teamName);
  const appOrigin = getAppBaseUrl({ ENVIRONMENT: environment?.trim().toLowerCase() });
  const acceptUrl = new URL('/invitations/' + encodeURIComponent(team.teamId), appOrigin).href;
  const markdown = `${inviter} invited you to join **${teamName}** on Aglit.\n\nSelect **Accept invitation**, then sign in with the email address that received this invitation. You can review the team before accepting. No work starts on a team computer until you accept.\n\nTo access the team, you’ll also need a one-time access code. Ask a team member who has access to one of the team’s devices to share the code displayed there.\n\nQuestions about this invitation? Reply to this email.`;
  return formatTeamWelcomeEmail(team, member.email, team.managerEmail, markdown, `\nReply to: ${team.managerEmail}`, {
    agentName: team.teamName,
    subject: `You’re invited to join ${safeName(team.teamName)} on Aglit`,
    headline: `Join ${team.teamName} on Aglit`,
    auditUrl: acceptUrl,
    auditLabel: 'Accept invitation',
    replyToEmail: team.managerEmail,
    allowReplies: true,
  });
}

function formatTeamWelcomeEmail(
  team: TeamDefinition,
  recipientEmail: string,
  senderEmail: string,
  markdown: string,
  plainFooter: string,
  options: AglitTaskEmailTemplateOptions & { subject: string; auditUrl: string; auditLabel: string },
) {
  const { subject, auditLabel, auditUrl, agentName = 'Aglit', allowReplies } = options;
  const html = renderAglitTaskEmail(markdown, options);
  const text = `${markdownToAglitEmailText(markdown)}\n\n${auditLabel}: ${auditUrl}${plainFooter}`;
  const boundary = `aglit-invite-${crypto.randomUUID()}`;
  const raw = [
    `From: =?UTF-8?B?${base64(agentName)}?= <${senderEmail}>`,
    ...(allowReplies ? [`Reply-To: ${team.managerEmail}`] : []),
    `To: ${recipientEmail}`,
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
