'use strict';
const { createGit } = require('./git-shared-checkout.cjs');
const { advanceSharedCheckout } = require('./advance-shared-checkout.cjs');

function advancePublishedPaths({ root, commit, branch, integrationBranch = null, leaseId = null, hooks = true }) {
  try {
    const git = createGit(root, {}, { hooks });
    const current = git.text(['symbolic-ref', '--short', 'HEAD']);
    // A publish to an unrelated branch must never replace this checkout.
    const mergeBase = current !== branch && current === integrationBranch;
    if (current !== branch && !mergeBase) return { skipped: true, reason: 'published branch is not checked out' };
    // A pushed candidate starts at the remote tip; retain any unpushed local commits.
    const head = git.text(['rev-parse', 'HEAD']);
    const divergent = git.run(['merge-base', '--is-ancestor', head, commit], { allowFail: true }).status !== 0;
    const result = advanceSharedCheckout({ root, ...((mergeBase || divergent) ? { merge: commit } : { target: commit }), partial: true, leaseId, hooks, mergePreference: 'theirs',
      label: 'automatic post-publish Dev update' });
    console.log(`Dev checkout: ${result.applied.length} path(s) applied; ${result.conflicts.length} waiting; HEAD ${result.head.slice(0, 10)}; target ${result.target.slice(0, 10)}.`);
    for (const item of result.autoResolved) console.log('  auto-resolved: ' + item.path + ': ' + item.reason);
    for (const item of result.conflicts) console.log(`  waiting: ${item.path}: ${item.reason}`);
    return result;
  } catch (error) {
    console.warn(`Published successfully; Dev checkout update deferred: ${error.message}`);
    return { deferred: true, reason: error.message };
  }
}
module.exports = { advancePublishedPaths };
