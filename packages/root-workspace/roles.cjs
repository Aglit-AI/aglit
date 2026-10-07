const guidance = require('./guidance.cjs');
exports.ROOT_IC_ROLE = { orgRole: 'ic', extendedSystemPrompt: 'Finish the assigned outcome in its existing task, follow general Aglit conventions and relevant skills, and report verified results and concrete blockers.' };
exports.ROOT_MANAGER_ROLE = { orgRole: 'manager', extendedSystemPrompt: guidance.ROOT_MANAGER_ROLE_PROMPT };
exports.extendRootRole = function (base, augmentation) {
  const extra = typeof augmentation.extendedSystemPrompt === 'string' ? augmentation.extendedSystemPrompt.trim() : '';
  const inherited = base.extendedSystemPrompt;
  return { ...base, ...augmentation, extendedSystemPrompt: extra.includes(inherited) ? extra : [inherited, extra].filter(Boolean).join('\n\n') };
};
exports.extendRootIC = augmentation => exports.extendRootRole(exports.ROOT_IC_ROLE, augmentation);
exports.extendRootManager = augmentation => exports.extendRootRole(exports.ROOT_MANAGER_ROLE, augmentation);
