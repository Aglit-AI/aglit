const fs = require('fs');
const os = require('os');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..', '..');
const lockDir = path.join(repoRoot, '.build-locks', 'default-workspace-dist.lock');
const ownerPath = path.join(lockDir, 'owner.json');
const ownerEnvKey = 'AGLIT_WORKSPACE_DIST_LOCK_OWNER';
const staleMs = Number(process.env.AGLIT_WORKSPACE_DIST_LOCK_STALE_MS || 30 * 60 * 1000);
const waitMs = Number(process.env.AGLIT_WORKSPACE_DIST_LOCK_WAIT_MS || 10 * 60 * 1000);

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function processExists(pid) {
  if (!Number.isFinite(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readOwner() {
  try {
    return JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
  } catch {
    return null;
  }
}

function isCurrentOwner(owner) {
  const token = process.env[ownerEnvKey];
  return Boolean(token && owner && owner.token === token);
}

function isStale(owner) {
  if (!owner) {
    return true;
  }
  const pid = Number(owner.pid);
  const startedAt = Date.parse(owner.startedAt || '');
  const age = Number.isFinite(startedAt) ? Date.now() - startedAt : Number.POSITIVE_INFINITY;
  return !processExists(pid) || age > staleMs;
}

function acquireWorkspaceDistLock(label = 'workspace dist mutation') {
  const existingOwner = readOwner();
  if (isCurrentOwner(existingOwner)) {
    return { acquired: false, token: process.env[ownerEnvKey] };
  }

  const start = Date.now();
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  while (Date.now() - start < waitMs) {
    try {
      fs.mkdirSync(path.dirname(lockDir), { recursive: true });
      fs.mkdirSync(lockDir);
      const owner = {
        pid: process.pid,
        token,
        label,
        hostname: os.hostname(),
        startedAt: new Date().toISOString(),
      };
      fs.writeFileSync(ownerPath, JSON.stringify(owner, null, 2) + '\n', 'utf8');
      process.env[ownerEnvKey] = token;
      return { acquired: true, token };
    } catch (error) {
      if (error && error.code !== 'EEXIST') {
        throw error;
      }
      const owner = readOwner();
      if (isCurrentOwner(owner)) {
        return { acquired: false, token: process.env[ownerEnvKey] };
      }
      if (isStale(owner)) {
        fs.rmSync(lockDir, { recursive: true, force: true });
        continue;
      }
      sleep(500);
    }
  }

  const owner = readOwner();
  throw new Error(
    `Timed out waiting for default-workspace dist lock (${label}). Current owner: ${JSON.stringify(
      owner || {},
      null,
      2
    )}`
  );
}

function releaseWorkspaceDistLock(lock) {
  if (!lock || !lock.acquired) {
    return;
  }
  const owner = readOwner();
  if (isCurrentOwner(owner)) {
    fs.rmSync(lockDir, { recursive: true, force: true });
  }
  if (process.env[ownerEnvKey] === lock.token) {
    delete process.env[ownerEnvKey];
  }
}

function withWorkspaceDistLock(label, callback) {
  const lock = acquireWorkspaceDistLock(label);
  try {
    return callback();
  } finally {
    releaseWorkspaceDistLock(lock);
  }
}

module.exports = {
  acquireWorkspaceDistLock,
  releaseWorkspaceDistLock,
  withWorkspaceDistLock,
};
