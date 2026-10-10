const GIB = 1024 ** 3;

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
  const required = requiredDeployerFreeBytes(options);
  if (!Number.isFinite(freeBytes) || freeBytes < required) {
    throw new Error(`Deployer has less than ${required / GIB} GiB free (${Math.floor(freeBytes / GIB)} GiB).`);
  }
  return required;
}
