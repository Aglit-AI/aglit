export const EVALUATION_TOOL_IDS = [
  '1p_agent_builder_submit_evaluation',
] as const;

export const EVALUATION_TOGGLE_DESCRIPTION =
  'Keeps the Submit Evaluation tool enabled so this agent can record feedback directly from sessions.';

export const SUBMIT_EVALUATION_TOOL_DESCRIPTION =
  'Submit evaluation about an agent or tool to help improve it. The evaluation will be stored and can be retrieved later using get_evaluation. Use this when you want to provide suggestions, report issues, or document improvement ideas. Use this especially when you believe a tool is missing, a browser/container sandbox is unsecure or insufficient, when you believe a reusable task can be generated, bugs with the system, etc. Session ID is automatically captured from the MCP context. You MUST use this tool before giving your final response to the user.';
