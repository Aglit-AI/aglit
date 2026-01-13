'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.CHAT_MODE_PARAM_VALUES =
  exports.APPROVAL_CLASSIFIER_AGENT_PREFIX =
  exports.INTENT_CLASSIFIER_AGENT_PREFIX =
  exports.HIDDEN_SESSION_ID =
    void 0;
exports.isHiddenSessionId = isHiddenSessionId;
exports.isHiddenAgentId = isHiddenAgentId;
exports.normalizeChatModeParam = normalizeChatModeParam;
exports.isValidChatModeParam = isValidChatModeParam;
exports.sanitizeBugReports = sanitizeBugReports;
// ============================================================================
// Hidden Session Constants
// ============================================================================
/**
 * Session ID used for ephemeral/hidden sessions that should not appear
 * in conversation history. Used by voice intent classifier, approval handler, etc.
 */
exports.HIDDEN_SESSION_ID = 'hidden';
/**
 * Agent ID prefix for voice intent classifier agents.
 * These agents and their sessions should be filtered from UI.
 */
exports.INTENT_CLASSIFIER_AGENT_PREFIX = 'voice-intent-classifier';
/**
 * Agent ID prefix for voice approval intent classifier agents.
 */
exports.APPROVAL_CLASSIFIER_AGENT_PREFIX = 'voice-approval-intent-classifier';
/**
 * Check if a session ID represents a hidden/ephemeral session.
 */
function isHiddenSessionId(sessionId) {
  return sessionId === exports.HIDDEN_SESSION_ID || sessionId === '';
}
/**
 * Check if an agent ID represents a hidden/ephemeral agent.
 */
function isHiddenAgentId(agentId) {
  if (!agentId) return false;
  return (
    agentId.startsWith(exports.INTENT_CLASSIFIER_AGENT_PREFIX) ||
    agentId.startsWith(exports.APPROVAL_CLASSIFIER_AGENT_PREFIX)
  );
}
/**
 * All valid chat mode values (union of UI mode and legacy params).
 */
exports.CHAT_MODE_PARAM_VALUES = ['text', 'voice', 'chat', 'speak'];
/**
 * Normalize a chat mode parameter to the canonical ChatUIMode.
 * 'speak' -> 'voice', 'chat' -> 'text'
 */
function normalizeChatModeParam(mode) {
  if (mode === 'voice' || mode === 'speak') {
    return 'voice';
  }
  if (mode === 'text' || mode === 'chat') {
    return 'text';
  }
  return null;
}
/**
 * Check if a value is a valid chat mode parameter.
 */
function isValidChatModeParam(value) {
  return typeof value === 'string' && exports.CHAT_MODE_PARAM_VALUES.includes(value);
}
function sanitizeBugReports(value, options = {}) {
  const { required = true } = options;
  if (typeof value === 'undefined') {
    return required
      ? {
          error:
            'bugs is required when finalizing the task. Provide [] if no bugs were encountered.',
        }
      : { bugs: undefined };
  }
  if (!Array.isArray(value)) {
    return {
      error: 'bugs must be an array of bug objects with name, description, date, and stacktrace.',
    };
  }
  const sanitized = [];
  for (let index = 0; index < value.length; index += 1) {
    const rawEntry = value[index];
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      return {
        error: `Bug entry at index ${index} must be an object containing name, description, date, and stacktrace.`,
      };
    }
    const entry = rawEntry;
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    const description = typeof entry.description === 'string' ? entry.description.trim() : '';
    const date = typeof entry.date === 'string' ? entry.date.trim() : '';
    const stacktrace = typeof entry.stacktrace === 'string' ? entry.stacktrace.trim() : '';
    if (!name || !description || !date || !stacktrace) {
      return {
        error: `Bug entry ${index + 1} must include non-empty name, description, date, and stacktrace strings.`,
      };
    }
    sanitized.push({
      name,
      description,
      date,
      stacktrace,
    });
  }
  return { bugs: sanitized };
}
