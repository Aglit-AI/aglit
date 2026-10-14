import fs from 'node:fs';

const GIB = 1024 ** 3;
const EMERGENCY_PIPELINE_FLOOR = 16 * GIB;

function exactObject(value, keys) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key)));
}

function pipelineEmergencyOverride() {
  const raw = process.env.AGLIT_PIPELINE_EMERGENCY_BUILD_CAPACITY_OVERRIDE;
  if (!raw) return null;
  let override;
  try { override = JSON.parse(raw); } catch { throw new Error('Invalid Pipeline emergency capacity authorization.'); }
  const fields = ['jobId', 'sha', 'deviceId', 'expiresAt', 'operator', 'reason', 'floorBytes', 'consumedAt'];
  if (!exactObject(override, fields) ||
      typeof override.jobId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(override.jobId) ||
      typeof override.sha !== 'string' || !/^[a-f0-9]{40}$/.test(override.sha) ||
      override.deviceId !== '6274c588cc041450' ||
      !Number.isSafeInteger(override.expiresAt) || override.expiresAt < 1 ||
      typeof override.operator !== 'string' || !override.operator.trim() || override.operator.length > 160 ||
      typeof override.reason !== 'string' || !override.reason.trim() || override.reason.length > 500 ||
      override.floorBytes !== EMERGENCY_PIPELINE_FLOOR ||
      !Number.isSafeInteger(override.consumedAt) || override.consumedAt > Date.now() ||
      override.consumedAt > override.expiresAt || override.expiresAt - override.consumedAt > 60 * 60 * 1000 ||
      process.env.AGLIT_PIPELINE_BUILD_JOB_ID !== override.jobId ||
      process.env.AGLIT_PIPELINE_BUILD_SHA !== override.sha) {
    throw new Error('Pipeline emergency capacity authorization does not match this build.');
  }

  const manifestPath = process.env.AGLIT_PIPELINE_BUILD_MANIFEST;
  const ledgerPath = process.env.AGLIT_PIPELINE_BUILD_OVERRIDE_LEDGER;
  if (!manifestPath || !ledgerPath || ![manifestPath, ledgerPath].every(path => requireAbsolutePath(path))) {
    throw new Error('Pipeline emergency capacity audit is unavailable.');
  }
  const manifestStat = fs.lstatSync(manifestPath);
  const ledgerStat = fs.lstatSync(ledgerPath);
  if (!manifestStat.isFile() || manifestStat.isSymbolicLink() || (manifestStat.mode & 0o077) !== 0 ||
      !ledgerStat.isFile() || ledgerStat.isSymbolicLink() || (ledgerStat.mode & 0o077) !== 0) {
    throw new Error('Pipeline emergency capacity audit is not private.');
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const sameGrant = value => fields.every(key => value?.[key] === override[key]);
  if (manifest.jobId !== override.jobId || manifest.source !== override.sha ||
      !['preparing', 'building'].includes(manifest.state) ||
      !sameGrant(manifest.emergencyBuildCapacityOverride) || !sameGrant(ledger)) {
    throw new Error('Pipeline emergency capacity audit does not match this build.');
  }
  return { override, manifestPath, manifest };
}

function requireAbsolutePath(value) {
  return typeof value === 'string' && value.length > 0 && (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value));
}

function recordCapacityCheck(audit, freeBytes, requiredBytes) {
  if (!audit) return;
  const { manifestPath, manifest } = audit;
  const entries = manifest.emergencyBuildCapacityOverride.checks ?? [];
  if (!Array.isArray(entries) || entries.length >= 8) throw new Error('Pipeline emergency capacity audit is full.');
  entries.push({ freeBytes, requiredBytes, checkedAt: Date.now() });
  manifest.emergencyBuildCapacityOverride.checks = entries;
  const tempPath = `${manifestPath}.${process.pid}.tmp`;
  const descriptor = fs.openSync(tempPath, 'wx', 0o600);
  try {
    fs.writeFileSync(descriptor, JSON.stringify(manifest) + '\n');
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  fs.renameSync(tempPath, manifestPath);
  console.log('PIPELINE_EMERGENCY_BUILD_CAPACITY_CHECK ' + JSON.stringify({
    jobId: audit.override.jobId,
    sha: audit.override.sha,
    freeBytes,
    requiredBytes,
    checkedAt: entries.at(-1).checkedAt,
  }));
}

/** Runtime deltas reuse installed dependencies and avoid a new Electron/native bundle. */
export function requiredDeployerFreeBytes({ runtimeDelta = false, dependenciesReady = false, sealedPayloadOnly = false } = {}) {
  // Verified adapter-only transfer makes no build/install/sealing copies. Retain
  // the system reserve; source preparation still uses the budgets below.
  if (sealedPayloadOnly) return 8 * GIB;
  // Keep an 8 GiB system reserve plus 8 GiB for API/renderer outputs, sealing and archives.
  // Cold dependency installs and full native packaging retain the full 25 GiB reserve.
  return (runtimeDelta && dependenciesReady ? 16 : 25) * GIB;
}

export function assertDeployerDiskCapacity(freeBytes, options) {
  const audit = pipelineEmergencyOverride();
  const required = audit ? EMERGENCY_PIPELINE_FLOOR : requiredDeployerFreeBytes(options);
  if (!Number.isFinite(freeBytes) || freeBytes < required) {
    recordCapacityCheck(audit, freeBytes, required);
    throw new Error(`Deployer has less than ${required / GIB} GiB free (${Math.floor(freeBytes / GIB)} GiB).`);
  }
  recordCapacityCheck(audit, freeBytes, required);
  return required;
}
