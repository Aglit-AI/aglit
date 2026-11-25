export const TASK_FINAL_REPLY_GUIDANCE =
  'After the final todo tool result, write one short plain-language final answer in chat. ' +
  'State what was asked, the outcome, a link to the verified proof (recording, screenshot, or commit), what was not verified, and any action the person still needs to take. ' +
  'A todo completion note is not the final answer. Do not send the answer through a tool.';

/** Shared agent-facing completion contract; keep it on every todo tool projection. */
export const TODO_COMPLETION_GUIDANCE =
  'Finish a useful outcome, then explicitly call p1_todo with action="mark_done" and a completionSummary of what changed and how it was checked. Proof is required and attached automatically from your newest successful source tool result since the todo was created (a browser/desktop/device capture first, otherwise command or file output), so run the real check right before marking done (mark_done fails if no check ran since the todo was created): for UI or visible bugs, exercise the original failing case in the tested app and take a screenshot of the feature working at every width named by the task; for nonvisual bugs, run the actual reproducer/regression command. Pass proof.filePath, proof.assetUri or proof.toolExecutionId only to choose different evidence. Never keep a todo open, or add one, only to publish proof elsewhere (for example a PR comment). Before the final reply, mark verified finished todos done; leave blocked/unverified work open. ' +
  TASK_FINAL_REPLY_GUIDANCE;

/** Returned when the last open to-do is marked done without proof a person can check. */
export const TASK_COMPLETION_PROOF_HINT =
  'This is the last open to-do, so marking it done marks the task complete and sends it to a person for review. ' +
  'Mark the task complete with proof they can check without reading logs. ' +
  'Hint: show the finished result working where it really runs (the app, the Console, a simulator or the device), capture it as a short screen recording, or a screenshot when a still image is enough, and pass it as proof.filePath or proof.assetUri. ' +
  'For work with nothing to watch, capture the output that settles it (the passing run, the published version, the deployed page) the same way. ' +
  'An automatically attached proof or a proof.toolExecutionId is not accepted for this last to-do. ' +
  'Write completionSummary for the reviewer: what changed, how to check it in a few steps, and what you did not verify. Then call mark_done again.';
