#!/usr/bin/env node

const fs = require('fs');
const os = require('os');
const path = require('path');

const deployRoot = process.env.AGLIT_DEPLOY_WORK_DIR
  ? path.resolve(process.env.AGLIT_DEPLOY_WORK_DIR)
  : path.join(os.homedir(), '.aglit-ai', 'deploy', 'aglit-ai');
const lockRoot = path.join(deployRoot, '.deploy-locks');
const pollMs = Math.max(100, Number(process.env.AGLIT_DEV_DEPLOY_WAIT_POLL_MS || 500));
const timeoutMs = Math.max(0, Number(process.env.AGLIT_DEV_DEPLOY_WAIT_MS || 7200000));
const staleMs = Math.max(1000, Number(process.env.AGLIT_HEAVY_DEPLOY_STALE_MS || 21600000));

const processExists = pid => {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
};

const activeLeases = () => {
  if (!fs.existsSync(lockRoot)) {
    return [];
  }
  return fs
    .readdirSync(lockRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.endsWith('.lease'))
    .flatMap(entry => {
      const ownerPath = path.join(lockRoot, entry.name, 'owner.json');
      try {
        const owner = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
        const heartbeatAt = Date.parse(owner.heartbeatAt || owner.startedAt || '');
        const current =
          processExists(Number(owner.pid)) &&
          Number.isFinite(heartbeatAt) &&
          Date.now() - heartbeatAt <= staleMs;
        return current ? [{ name: entry.name, owner }] : [];
      } catch {
        return [];
      }
    });
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const main = async () => {
  if (process.env.AGLIT_DEV_BYPASS_HEAVY_DEPLOY_WAIT === '1') {
    return;
  }
  const deadline = Date.now() + timeoutMs;
  let announced = false;
  for (;;) {
    const leases = activeLeases();
    if (leases.length === 0) {
      if (announced) {
        console.log('[dev-restart] Heavy deploy finished; continuing one coalesced restart.');
      }
      return;
    }
    if (!announced) {
      const owners = leases
        .map(({ owner }) => `${owner.label || 'heavy-deploy'} pid=${owner.pid || 'unknown'}`)
        .join(', ');
      console.log(`[dev-restart] Deferring Electron rebuild while ${owners} is active.`);
      announced = true;
    }
    if (timeoutMs > 0 && Date.now() >= deadline) {
      console.warn('[dev-restart] Heavy deploy wait timed out; continuing restart.');
      return;
    }
    await sleep(pollMs);
  }
};

main().catch(error => {
  console.error('[dev-restart] Failed while waiting for heavy deploy release:', error);
  process.exit(1);
});
