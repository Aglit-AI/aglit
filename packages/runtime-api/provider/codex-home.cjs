'use strict';
const path = require('node:path');
const { createHash } = require('node:crypto');
const { validateCodexHistoryBinding } = require('./codex-history.cjs');

/** Pure path selection for an admitted employee/account; does not discover, copy or create homes. */
function resolveCodexEmployeeHome(scope, binding) {
  for (const key of ['employeeRoot', 'originalDeviceId', 'employeeId', 'accountNamespace']) {
    if (typeof scope[key] !== 'string' || !scope[key].trim())
      throw new Error(`An admitted native ${key} is required`);
  }
  if (!path.isAbsolute(scope.employeeRoot)) throw new Error('An absolute employee root is required');
  const namespace = createHash('sha256').update(scope.accountNamespace).digest('hex');
  const canonicalHome = path.join(scope.employeeRoot, '.codex-accounts', namespace);
  let codexDir = canonicalHome;
  let threadId;
  if (binding !== undefined && binding !== null) {
    // Old homes are admitted by the original runtime's explicit owner plan, not
    // by reading a path from the pointer and treating it as a capability.
    const homes = [canonicalHome, ...(scope.admittedOriginalHomes ?? [])];
    if (!homes.some(home => typeof home === 'string' && path.isAbsolute(home) && home === binding.originalCodexHome))
      throw new Error('The original native home has not been admitted');
    const verified = validateCodexHistoryBinding(binding, { ...scope, originalCodexHome: binding.originalCodexHome });
    codexDir = verified.originalCodexHome;
    threadId = verified.threadId;
  }
  return Object.freeze({ codexDir, ...(threadId ? { threadId } : {}) });
}
module.exports = { resolveCodexEmployeeHome };
