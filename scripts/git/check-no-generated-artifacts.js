#!/usr/bin/env node
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const captureRoots = [
  'docs/remote-access/screenshots/', '.agents/proofs/', 'proof/', 'AGLE-417/', 'release-proof/',
];
const authoredExtensions = new Set(['.md', '.mdx', '.rst']);
const mediaExtensions = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.webm', '.mov']);

function artifactReason(name, repoRoot = process.cwd()) {
  const sourcePath = /^packages\/[^/]+\/(?:src|electron|shared)\//.test(name);
  if (sourcePath && /\.(?:js|d\.ts)\.map$/.test(name))
    return 'in-source compiler map';
  if (sourcePath && name.endsWith('.d.ts') &&
      fs.existsSync(path.join(repoRoot, name.slice(0, -5) + '.ts')))
    return 'declaration beside authoritative TypeScript';
  if (/^docs\/remote-access\/(?:canary-report-|qa-chat-panel-).*\.html$/.test(name) ||
      /^docs\/remote-access\/(?:zero-downtime-|mac-bootstrap-deploy-health-|primary-assistant-email-canary-).*\.(?:ndjson|json|stop)$/.test(name))
    return 'task/session run capture';
  if (/^packages\/desktop-app\/(?:15|Triggered rebuild|echo|sleep|tail)$/.test(name))
    return 'shell scratch artifact';
  const extension = path.posix.extname(name).toLowerCase();
  if (captureRoots.some(root => name.startsWith(root)) && !authoredExtensions.has(extension))
    return 'task/session capture';
  if (name.startsWith('docs/web-mock-reference/') && mediaExtensions.has(extension))
    return 'archived mock capture';
  if (name === 'agle2028-task-chat-proof.png') return 'task/session capture';
  if (name.startsWith('.swift-cache/')) return 'native compiler cache';
  if (name.startsWith('test-coverage-reports/') || /(?:^|\/)coverage\//.test(name))
    return 'generated coverage output';
  if (/^QA_OK_[^/]+\//.test(name)) return 'temporary QA browser profile';
  if (name.startsWith('packages/desktop-app/native/') && name.includes('/.build/'))
    return 'native compiler cache';
  if (name.startsWith('packages/public-api/remote-access-dev-dist/'))
    return 'generated development bundle';
  return null;
}

function stagedArtifacts(repoRoot = process.cwd()) {
  const names = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMRT', '-z'],
    { cwd: repoRoot, encoding: 'utf8', timeout: 10000 });
  return names.split('\0').filter(Boolean).flatMap(name => {
    const reason = artifactReason(name, repoRoot);
    return reason ? [{ name, reason }] : [];
  });
}

function main() {
  const rejected = stagedArtifacts();
  if (!rejected.length) return;
  console.error('Keep generated artifacts outside Git. Store captures in the owning task/session.');
  for (const item of rejected.slice(0, 20))
    console.error(`  ${JSON.stringify(item.name)} (${item.reason})`);
  if (rejected.length > 20) console.error(`  ... ${rejected.length - 20} more artifacts`);
  process.exitCode = 1;
}

module.exports = { artifactReason, stagedArtifacts };
if (require.main === module) main();