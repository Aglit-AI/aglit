/** Policy inputs are backend-resolved facts, never provider tool arguments. */
function consumerToolApprovalMode(value) {
  return value === 'intelligent' || value === 'read_only' || value === 'all' ? value : null;
}

function consumerToolRequiresApproval(input) {
  if (input.mode === 'all') return true;
  if (input.sensitive) return true;
  if (input.mode === 'read_only') return !input.readOnly;
  if (input.riskScore !== null && input.riskScore > 75) return true;
  return !input.readOnly && input.policyRequiresApproval !== false;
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

module.exports = { consumerToolApprovalMode, consumerToolRequiresApproval, shouldRequireRuntimeToolApproval };
