/** Shared agent-facing completion contract; keep it on every todo tool projection. */
export const TODO_COMPLETION_GUIDANCE =
  "Completion requires completionSummary and proof: a high-quality inspected image showing the result, or the Tool Execution ID returned by an earlier successful source tool in this session. The source must precede this completion call and render to a readable mobile notification image. Never use this completion call's own ID, another todo execution, or a task-status receipt.";
