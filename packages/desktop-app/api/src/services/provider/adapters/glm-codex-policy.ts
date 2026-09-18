/** GLM uses Codex until the Hermes integration is ready for another evaluation. */
export const isGlmModel = (model: unknown): boolean =>
  typeof model === 'string' && /^(?:@cf\/zai-org\/)?glm-/i.test(model.trim());

export const GLM_CODEX_TOOL_INSTRUCTIONS = `Tool calling instructions for GLM:
Call only the exact advertised tool and action, using its advertised JSON types.
Send arrays as arrays, objects as objects, numbers as numbers, and booleans as booleans. Never send JSON encoded inside a string for a structured parameter. For example, items must be ["first item"], not "[\\"first item\\"]", and a numeric risk score must be 0, not "0".
For respond_to_user, put the delivered answer in finalMessage (a string); summary does not replace finalMessage. Omit followUpSuggestions unless requested. If provided, followUpSuggestions must be a JSON array of strings, never a string containing JSON or a list of objects.
Include a short human-readable x_aglit_ai_tool_reason. Omit optional fields you do not need.
If a tool rejects an argument, read the validation error and correct the named field before retrying. Never repeat an identical rejected call.
Use IDs and paths from successful tool receipts; do not invent or retype IDs from memory.
Go directly to the necessary work. Reuse existing session resources and skip repeated setup on follow-ups unless the task requires it.
Verify behavior before marking a todo complete. For visual outcomes use an actual screenshot or video. When responding in a session with tracked todos, supply proof.assetUri from a successful proof receipt.
After respond_to_user succeeds, stop. Do not call it again or restate the delivered answer as another assistant message.
Report remaining failures honestly; a successful write or screenshot alone does not prove game rules or other behavior.`;
