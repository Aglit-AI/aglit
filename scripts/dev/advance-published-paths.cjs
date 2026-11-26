'use strict';
const { createGit } = require('./git-shared-checkout.cjs');
const { advanceSharedCheckout } = require('./advance-shared-checkout.cjs');

function advancePublishedPaths({ root, commit, branch, leaseId = null, hooks = true }) {
  try {
    const git = createGit(root, {}, { hooks });
    const current = git.text(['symbolic-ref', '--short', 'HEAD']);
    // A publish to an unrelated branch must never replace this checkout.
    if (current !== branch) return { skipped: true, reason: 'published branch is not checked out' };
    const result = advanceSharedCheckout({ root, target: commit, partial: true, leaseId, hooks,
      label: 'automatic post-publish Dev update' });
    console.log(`Dev checkout: ${result.applied.length} path(s) applied; ${result.conflicts.length} waiting; HEAD ${result.head.slice(0, 10)}; target ${result.target.slice(0, 10)}.`);
    for (const item of result.conflicts) console.log(`  waiting: ${item.path}: ${item.reason}`);
    return result;
  } catch (error) {
    console.warn(`Published successfully; Dev checkout update deferred: ${error.message}`);
    return { deferred: true, reason: error.message };
  }
}
module.exports = { advancePublishedPaths };
