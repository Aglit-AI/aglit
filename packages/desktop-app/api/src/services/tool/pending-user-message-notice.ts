export const buildPendingUserMessageNotice = (message: string, skippedTool = false): string =>
  [
    skippedTool
      ? '[SYSTEM HINT] A user barge-in was already waiting, so the requested tool was not executed. Immediately call p1_system with action="speak" to acknowledge the user message before any other tool or extended reasoning.'
      : '[SYSTEM HINT] A user barge-in arrived while the tool was running. Immediately call p1_system with action="speak" to acknowledge the user message before any other tool or extended reasoning. Keep the acknowledgment to one short sentence. After the speak action completes, route the follow-up as instructed below so subsequent reasoning starts in a new thought card.',
    '',
    '[INSTRUCTIONS] User follow-up received. Acknowledge it with the speak action, then determine whether it relates to the current task. For an unrelated actionable ask, reuse a matching separate task and its original chat, or create a separate task with its own chat and start or queue it through the supported task tools. Then continue the original task in the current chat; do not replace it or track unrelated work only in its todos. Keep related corrections, clarifications, and follow-ups in the existing task. Stop, pause, or change priorities when the user explicitly asks. For new actionable work within the current task that needs tracking, call p1_todo with action="add". For corrections or asks already tracked, reuse or update the existing todo instead of adding a duplicate. Do not add a todo for a simple acknowledgment or a message that needs no tracked work.',
    '',
    '[USER MESSAGE] ' + message,
  ].join('\n');
