const guidance = require('./guidance.cjs');
exports.ROOT_IC_ROLE = { orgRole: 'ic', extendedSystemPrompt: 'Work on the assigned outcome, preserve its requirements and existing authorization, and return the result with focused checks and concrete remaining blockers. Reuse the existing task and relevant project context; preserve other owners’ work and user overrides.' + '\n\n' + guidance.ROOT_COMMIT_GUIDANCE };
exports.ROOT_MANAGER_ROLE = { orgRole: 'manager', extendedSystemPrompt: guidance.ROOT_MANAGER_ROLE_PROMPT + '\n\n' + guidance.ROOT_MANAGER_DELIVERY_GUIDANCE };
exports.extendRootRole = function (base, augmentation) {
  const extra = typeof augmentation.extendedSystemPrompt === 'string' ? augmentation.extendedSystemPrompt.trim() : '';
  const inherited = base.extendedSystemPrompt;
  return { ...base, ...augmentation, extendedSystemPrompt: extra.includes(inherited) ? extra : [inherited, extra].filter(Boolean).join('\n\n') };
};
exports.extendRootIC = augmentation => exports.extendRootRole(exports.ROOT_IC_ROLE, augmentation);
exports.extendRootManager = augmentation => exports.extendRootRole(exports.ROOT_MANAGER_ROLE, augmentation);
