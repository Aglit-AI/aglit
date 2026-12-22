// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import type { DesktopTeamExtension } from '../../../../packages/desktop-app/api/src/edition';

/** Share one chat with another person, or stop sharing it. */
export const changeChatParticipant: DesktopTeamExtension['changeChatParticipant'] = (chats, { action, employeeId, sessionId, email }) => {
  const value = email.trim().toLowerCase();
  const others = chats.sessionParticipantEmails(sessionId).filter(existing => existing !== value);
  return chats.updateSessionParticipantEmails(employeeId, sessionId, action === 'add' ? [...others, value] : others);
};
