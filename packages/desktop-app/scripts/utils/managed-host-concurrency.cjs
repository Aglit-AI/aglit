/** Limit simultaneous transport hosts without changing each host's serialized VM installs. */
function resolveManagedHostConcurrency(hostCount, configured) {
  const available = Math.max(1, hostCount);
  if (!configured || !configured.trim()) return available;
  if (!/^[1-9][0-9]*$/.test(configured.trim())) {
    throw new Error('AGLIT_MANAGED_HOST_CONCURRENCY must be a positive integer.');
  }
  const limit = Number(configured.trim());
  if (!Number.isSafeInteger(limit)) {
    throw new Error('AGLIT_MANAGED_HOST_CONCURRENCY must be a safe positive integer.');
  }
  return Math.min(available, limit);
}
module.exports = { resolveManagedHostConcurrency };
