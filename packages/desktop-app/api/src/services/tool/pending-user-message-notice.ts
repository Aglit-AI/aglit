export const buildPendingUserMessageNotice = (message: string, skippedTool = false): string =>
  [
    skippedTool
      ? '[SYSTEM HINT] A user barge-in was already waiting, so the requested tool was not executed. Immediately call p1_system with action="speak" to acknowledge the user message before any other tool or extended reasoning.'
      : '[SYSTEM HINT] A user barge-in arrived while the tool was running. Immediately call p1_system with action="speak" to acknowledge the user message before any other tool or extended reasoning. Keep the acknowledgment to one short sentence. After the speak action completes, continue or pivot to the latest user direction so subsequent reasoning starts in a new thought card.',
    '',
    '[INSTRUCTIONS] User follow-up received. Acknowledge it with the speak action, then follow the latest direction. After acknowledging, if the message introduces a new actionable ask that needs tracking, call p1_todo with action="add" to track it. For corrections or asks already tracked, reuse or update the existing todo instead of adding a duplicate. Do not add a todo for a simple acknowledgment or a message that needs no tracked work.',
    '',
    '[USER MESSAGE] ' + message,
  ].join('\n');
