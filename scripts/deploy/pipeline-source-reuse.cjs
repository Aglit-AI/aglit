'use strict';
// A reusable checkout must not overwrite the frozen preparation of an unsettled
// publication. Retain it and queue recovery instead of allocating another copy.
const fs = require('node:fs'), path = require('node:path');
function read(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 65536 || stat.mode & 0o077 || process.getuid && stat.uid !== process.getuid()) throw Error('Protected Pipeline source custody required');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function sourceReusable(value) {
  return value.finished === true && value.completionAcknowledged === true && value.children?.length === 0 &&
    ((value.success === true && value.completionProof?.state === 'succeeded' && value.publication === 'settled' && value.publicationSettlement?.outcome === 'settled-success') ||
     (value.success === false && value.completionProof?.state === 'failed' && value.publication === 'unknown'));
}
function assertSourceReusable(config, source, jobId) {
  const { artifactRoot } = require('./pipeline-build-workspace.cjs');
  const root = path.join(artifactRoot(config), 'jobs');
  if (!fs.existsSync(root)) return;
  const directory = fs.lstatSync(root);
  if (!directory.isDirectory() || directory.isSymbolicLink()) throw Error('Protected Pipeline job directory required');
  const jobs = fs.readdirSync(root, { withFileTypes: true });
  if (jobs.length > 1024) throw Error('Pipeline receipt inventory reached its bound; no new source allocated');
  for (const entry of jobs) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(entry.name) || entry.name === jobId) continue;
    const file = path.join(root, entry.name, 'resource-lifecycle.json');
    if (!fs.existsSync(file)) continue;
    const value = read(file);
    if (value.sourceRoot === source && !sourceReusable(value)) throw Error('Pipeline source retained for an unsettled publication; reconcile its original job before reusing this lane');
  }
}
module.exports = { assertSourceReusable, sourceReusable };
