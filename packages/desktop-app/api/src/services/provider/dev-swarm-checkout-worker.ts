import { parentPort, workerData } from 'node:worker_threads';

const shared = require('../../../../../../scripts/dev/git-shared-checkout.cjs');
const { advanceSharedCheckout } = require('../../../../../../scripts/dev/advance-shared-checkout.cjs');

type Conflict = { path: string; reason: string; kind: 'merge' | 'local' | 'lease' };
type Change = { path: string; reason: string };
type Preview = {
  updates: number;
  merged_local: number;
  auto_resolved: Change[];
  conflicts: Conflict[];
};

export type CheckoutOperation = {
  kind: 'scan';
  root: string;
  head: string;
  base?: string;
} | {
  kind: 'inspect';
  root: string;
  gitDir: string;
  previewRef?: string;
} | {
  kind: 'advance';
  root: string;
  ref: string;
};

export type CheckoutInspection = {
  preview?: Preview;
  stale: { path: string; commit: string }[];
  leases: { id: string; paths: string[]; owner: string; reason: string; expires_at: string }[];
};

export type CheckoutAdvance = { autoResolved: Change[]; conflicts: Conflict[] };

const projectData = (operation: Extract<CheckoutOperation, {kind: 'inspect'}>): CheckoutInspection => {
  const { root, gitDir, previewRef } = operation;
  let preview: Preview | undefined;
  if (previewRef) {
    const result = advanceSharedCheckout({ root, merge: previewRef, dryRun: true, hooks: false });
    let updates = 0;
    let mergedLocal = 0;
    for (const item of result.plan) {
      if (item.action !== 'index') updates++;
      if (item.action === 'merge') mergedLocal++;
    }
    preview = { updates, merged_local: mergedLocal, auto_resolved: result.autoResolved, conflicts: result.conflicts };
  }
  const git = shared.createGit(root, {}, { hooks: false });
  return {
    preview,
    stale: shared.staleFiles(git, root).slice(0, 200),
    leases: shared.listLeases(gitDir).map(
      ({ id, paths, owner, reason, expires_at }: CheckoutInspection['leases'][number]) =>
        ({ id, paths: paths.slice(0, 200), owner, reason, expires_at })
    ),
  };
};

const advance = ({ root, ref }: Extract<CheckoutOperation, {kind: 'advance'}>): CheckoutAdvance => {
  const result = advanceSharedCheckout({ root, merge: ref, hooks: false, label: 'project page sync with ' + ref });
  return { autoResolved: result.autoResolved, conflicts: result.conflicts };
};

const operation = workerData as CheckoutOperation;
if (!parentPort) throw new Error('Dev Swarm checkout worker requires a parent');
if (operation.kind === 'scan') {
  const { scanRange } = require('../../../../../../scripts/dev/scan-git-content.cjs');
  scanRange(operation.root, operation.head, operation.base, 'origin');
  parentPort.postMessage(true);
} else {
  parentPort.postMessage(operation.kind === 'inspect' ? projectData(operation) : advance(operation));
}
