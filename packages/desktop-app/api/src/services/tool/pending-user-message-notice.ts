import { USER_WORK_GUIDANCE } from '../chat/user-followup-guidance';

export const buildPendingUserMessageNotice = (message: string, skippedTool = false): string =>
  [
    skippedTool
      ? '[SYSTEM HINT] A user barge-in was already waiting, so the requested tool was not executed.'
      : '[SYSTEM HINT] A user barge-in arrived while the tool was running. After the speak action completes, subsequent reasoning starts in a new thought card.',
    '',
    '[INSTRUCTIONS] ' + USER_WORK_GUIDANCE,
    '',
    '[USER MESSAGE] ' + message,
  ].join('\n');
