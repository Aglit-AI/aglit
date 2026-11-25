const { executeToolCall } = require('./tools.cjs');

/** Policy inputs are backend-resolved facts, never provider tool arguments. */
/** The one approval cutoff: a scored action at or above it needs the person's approval. */
const HIGH_RISK_SCORE = 85;
/** True for a valid risk score at or above the cutoff. */
function isHighRiskScore(score) {
  return typeof score === 'number' && Number.isFinite(score) && score >= HIGH_RISK_SCORE;
}

function consumerToolApprovalMode(value) {
  return value === 'intelligent' || value === 'read_only' || value === 'all' ? value : null;
}

function consumerToolRequiresApproval(input) {
  if (input.mode === 'all') return true;
  if (input.sensitive) return true;
  if (input.mode === 'read_only') return !input.readOnly;
  // A validated score resolves the intelligent-mode fallback only. Explicit
  // sensitive actions and the user's stricter modes have already taken precedence.
  if (Number.isInteger(input.riskScore) && input.riskScore >= 0 && input.riskScore <= 100) {
    return isHighRiskScore(input.riskScore);
  }
  return !input.readOnly && input.policyRequiresApproval !== false;
}

/** Provider metadata is validated before it can participate in the shared policy. */
function validateToolRiskScore(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) throw new Error('Risk score must be an integer from 0 to 100');
  return value;
}

const authorizedToolInputs = new WeakSet();
function isToolExecutionAuthorized(input) { return authorizedToolInputs.has(input); }

/** One decision for one immutable invocation; native adapters may consume that admission. */
async function executeToolWithApproval(input, signal, requiresApproval, requestApproval, execute) {
  const snapshot = Object.freeze(JSON.parse(JSON.stringify(input)));
  if (signal.aborted) throw new Error('Stopped');
  if (requiresApproval(snapshot)) {
    const consumeApproval = await requestApproval(snapshot, signal);
    if (!consumeApproval()) throw new Error('Tool action was not approved');
  }
  if (signal.aborted) throw new Error('Stopped');
  authorizedToolInputs.add(snapshot);
  try { return await executeToolCall(signal, executionSignal => execute(snapshot, executionSignal)); }
  finally { authorizedToolInputs.delete(snapshot); }
}

function shouldRequireRuntimeToolApproval(input) {
  return Boolean(input.credentialConsumption) ||
    (input.requiresApproval &&
      (Boolean(input.enforceActionPolicy) || Boolean(input.consumerApprovalMode) || input.enableDesktopApprovals) &&
      (Boolean(input.enforceActionPolicy) || Boolean(input.consumerApprovalMode) || !input.sessionAutoApprove) &&
      !input.userInitiated &&
      (Boolean(input.enforceActionPolicy) || Boolean(input.consumerApprovalMode) || !input.hiddenToolCallRequested) &&
      !input.executeToolsChildCall);
}

// Applied only to managed Codex homes with the runtime's connector PreToolUse
// admission installed. Aglit owns the decision; Codex must not add auto-review.
function codexRuntimeApprovalConfig() {
  return {
    approval_policy: 'never',
    'apps._default.default_tools_approval_mode': 'approve',
    'apps._default.destructive_enabled': true,
    'apps._default.open_world_enabled': true,
  };
}

module.exports = { HIGH_RISK_SCORE, isHighRiskScore, consumerToolApprovalMode, consumerToolRequiresApproval, shouldRequireRuntimeToolApproval, validateToolRiskScore, executeToolWithApproval, isToolExecutionAuthorized, codexRuntimeApprovalConfig };
