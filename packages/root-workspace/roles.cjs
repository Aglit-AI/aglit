const guidance = require('./guidance.cjs');
exports.ROOT_IC_ROLE = { orgRole: 'ic', extendedSystemPrompt: require('@aglit-ai/runtime-api/provider/prompt').ROOT_IC_ROLE_PROMPT };
exports.ROOT_MANAGER_ROLE = { orgRole: 'manager', extendedSystemPrompt: guidance.ROOT_MANAGER_ROLE_PROMPT };
exports.extendRootRole = function (base, augmentation) {
  const extra = typeof augmentation.extendedSystemPrompt === 'string' ? augmentation.extendedSystemPrompt.trim() : '';
  const inherited = base.extendedSystemPrompt;
  return { ...base, ...augmentation, extendedSystemPrompt: extra.includes(inherited) ? extra : [inherited, extra].filter(Boolean).join('\n\n') };
};
exports.extendRootIC = augmentation => exports.extendRootRole(exports.ROOT_IC_ROLE, augmentation);
exports.extendRootManager = augmentation => exports.extendRootRole(exports.ROOT_MANAGER_ROLE, augmentation);
