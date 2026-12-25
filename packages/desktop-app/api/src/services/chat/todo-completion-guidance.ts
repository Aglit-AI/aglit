export const TASK_FINAL_REPLY_GUIDANCE =
  'After the final todo tool result, write one short plain-language final answer in chat. ' +
  'State what was asked, the outcome, a link to the verified proof (recording, screenshot, or commit), what was not verified, and any action the person still needs to take. ' +
  'A todo completion note is not the final answer. Do not send the answer through a tool.';

/** Shared agent-facing completion contract; keep it on every todo tool projection. */
export const TODO_COMPLETION_GUIDANCE =
  'Verify the requested outcome before calling p1_todo action="mark_done". Include a completionSummary describing what changed, the check and any limits. ' +
  'For the last open todo, pass an inspected proof.filePath or proof.assetUri on the first call. Reuse a matching capture or output from the actual check. ' +
  'Earlier todos can use proof.toolExecutionId or automatically attach the newest successful source result since the todo was created. Run the check before marking done. ' +
  'For visible fixes, reproduce the original case in the tested app and inspect a screenshot or recording at each requested width. For nonvisual bugs, preserve the real reproducer or regression output. ' +
  'Mark verified todos done before the final reply. Leave blocked or unverified work open. Never add a todo just to publish proof elsewhere. ' +
  TASK_FINAL_REPLY_GUIDANCE;

/** Returned when the last open to-do is marked done without proof a person can check. */
export const TASK_COMPLETION_PROOF_HINT =
  'This is the last open todo. Mark it done with proof a person can check during task review. ' +
  'Hint: show the finished result working where it really runs (the app, the Console, a simulator or the device), capture it as a short screen recording, or a screenshot when a still image is enough, and pass it as proof.filePath or proof.assetUri. ' +
  'For work with nothing to watch, capture the output that settles it (the passing run, the published version, the deployed page) the same way. ' +
  'An automatically attached proof or a proof.toolExecutionId is not accepted for this last to-do. ' +
  'Write completionSummary for the reviewer: what changed, how to check it in a few steps, and what you did not verify. Then call mark_done again.';
