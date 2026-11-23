#!/usr/bin/env node
'use strict';
// Lease specific paths of a shared checkout while a sync resolves them.
// commit-owned-paths.cjs and advance-shared-checkout.cjs refuse leased paths
// (with "Dev sync in progress") for everyone but the holder; nothing else in
// the checkout is paused. Leases expire on their own.
//
//   node scripts/dev/path-lease.cjs acquire --owner "<chat or agent>" --reason "Sync from master" [--minutes 15] -- <paths>
//   node scripts/dev/path-lease.cjs release <lease-id>
//   node scripts/dev/path-lease.cjs list
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
const path = require('node:path');
const { createGit, repoRoot, acquireLease, releaseLease, listLeases } = require('./git-shared-checkout.cjs');

try {
  const [command, ...rest] = process.argv.slice(2);
  const root = repoRoot();
  const gitDir = path.resolve(root, createGit(root).text(['rev-parse', '--git-dir']));
  if (command === 'list') {
    for (const lease of listLeases(gitDir)) console.log(`${lease.id}  ${lease.owner}  ${lease.reason}  until ${lease.expires_at}\n  ${lease.paths.join('\n  ')}`);
  } else if (command === 'release') {
    releaseLease(gitDir, rest[0]);
    console.log(`Released ${rest[0]}`);
  } else if (command === 'acquire') {
    const split = rest.indexOf('--');
    const options = split < 0 ? rest : rest.slice(0, split);
    const paths = split < 0 ? [] : rest.slice(split + 1);
    const value = name => { const index = options.indexOf(name); return index < 0 ? undefined : options[index + 1]; };
    if (!value('--owner') || !value('--reason')) throw Error('--owner and --reason are required');
    const minutes = Number(value('--minutes') ?? 15);
    if (!(minutes > 0 && minutes <= 120)) throw Error('--minutes must be between 1 and 120');
    const lease = acquireLease(gitDir, { paths, owner: value('--owner'), reason: value('--reason'), ttlMs: minutes * 60_000 });
    console.log(lease.id);
  } else {
    throw Error('Usage: path-lease.cjs acquire|release|list (see the header)');
  }
} catch (error) {
  console.error(`path-lease: ${error.message}`);
  process.exit(1);
}
