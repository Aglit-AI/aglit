'use strict';

const { randomUUID } = require('node:crypto');
const { lstat, mkdir, rename, rm, writeFile } = require('node:fs/promises');
const { homedir } = require('node:os');
const path = require('node:path');

async function saveCostReport(report) {
  const directory = path.join(homedir(), '.aglit-ai', 'cloudflare-cost');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  const privateOnPosix = process.platform === 'win32' || (info.uid === process.getuid() && !(info.mode & 0o077));
  if (!info.isDirectory() || !privateOnPosix) {
    throw Error('Cost history requires a private directory owned by the current user: ' + directory);
  }
  const recordedAt = new Date().toISOString();
  const destination = path.join(directory, recordedAt.replaceAll(':', '-') + '-' + randomUUID() + '.json');
  const temporary = destination + '.tmp';
  const record = {
    schemaVersion: 1,
    recordedAt,
    ...report,
    // Custom paths may embed account or device identifiers. Keep the case label.
    ...(report.cases && { cases: report.cases.map(({ path: _path, ...metrics }) => metrics) }),
  };
  try {
    await writeFile(temporary, JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
  return destination;
}

module.exports = { saveCostReport };
