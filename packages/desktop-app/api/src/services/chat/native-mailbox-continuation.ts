// Runtime-owned wake-up prompts carry no new authored request. Only these exact
// triggers may yield their first inference turn to durable pending human input.
export const FOLLOW_UP_CONTINUATION_PROMPT =
  'Continue this existing conversation. Process pending follow-ups in arrival order before resuming prior work.';
export const NATIVE_MAILBOX_CONTINUATION_PROMPT =
  'Continue this existing native conversation. New follow-ups are waiting in the durable mailbox. Call p1_system wait with seconds=1 to receive them before any other action. Handle every message in arrival order and distinguish agent feedback from human direction.';
export const NATIVE_MAILBOX_RECOVERY_PROMPT =
  'Continue this existing native conversation. Follow-ups arrived before the previous process exited. Call p1_system wait with seconds=1 to receive the durable mailbox before taking further action. Handle every queued message in arrival order, distinguishing reviewer feedback from human direction.';

export const isNativeMailboxContinuation = (prompt: string): boolean =>
  [
    FOLLOW_UP_CONTINUATION_PROMPT,
    NATIVE_MAILBOX_CONTINUATION_PROMPT,
    NATIVE_MAILBOX_RECOVERY_PROMPT,
  ].includes(prompt);
