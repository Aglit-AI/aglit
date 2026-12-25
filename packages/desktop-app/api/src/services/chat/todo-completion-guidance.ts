export const TASK_FINAL_REPLY_GUIDANCE =
  'After the final todo tool result, write one short plain-language final answer in chat. ' +
  'State what was asked, the outcome, a link to the verified proof (recording, screenshot, or commit), what was not verified, and any action the person still needs to take. ' +
  'A todo completion note is not the final answer. Do not send the answer through a tool.';

export const FILE_RESULT_PROOF_GUIDANCE =
  'For a text deliverable, use the latest complete p1_file view sessionReadPath as proof.filePath. Keep the original extension after cleanup. ' +
  'For code changes, show the behavior or reproducer output.';

/** Shared agent-facing completion contract; keep it on every todo tool projection. */
export const TODO_COMPLETION_GUIDANCE =
  'Verify the requested outcome before calling p1_todo action="mark_done". Include a completionSummary describing what changed, the check and any limits. ' +
  'For the last open todo, pass an inspected proof.filePath or proof.assetUri on the first call. Reuse a matching capture or output from the actual check. ' +
  FILE_RESULT_PROOF_GUIDANCE + ' ' +
  'Earlier todos can use proof.toolExecutionId or automatically attach the newest successful source result since the todo was created. Run the check before marking done. ' +
  'For visible fixes, reproduce the original case in the tested app and inspect a screenshot or recording at each requested width. For nonvisual bugs, preserve the real reproducer or regression output. ' +
  'Mark verified todos done before the final reply. Leave blocked or unverified work open. Never add a todo just to publish proof elsewhere. ' +
  TASK_FINAL_REPLY_GUIDANCE;

/** Returned when the last open to-do is marked done without proof a person can check. */
export const TASK_COMPLETION_PROOF_HINT =
  'This is the last open todo. Mark it done with proof a person can check during task review. ' +
  'Pass a screenshot or short recording of the result in the actual app or device as proof.filePath or proof.assetUri. ' +
  FILE_RESULT_PROOF_GUIDANCE + ' Retrieve the exact path with view_tool_result on that read if needed. ' +
  'This last todo requires an explicit file or asset. Automatic proof and a tool execution ID alone cannot complete it. ' +
  'In completionSummary explain what changed, how to check it and what remains unverified. Then call mark_done again.';
