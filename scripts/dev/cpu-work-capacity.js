'use strict';

const os = require('node:os');

function capacityFromIdlePercent(idlePercent, coreCount = os.cpus().length) {
  const idle = Math.max(0, Math.min(100, Number(idlePercent) || 0));
  const cores = Math.max(1, Number(coreCount) || 1);
  const freeCores = (idle / 100) * cores;
  return {
    idlePercent: idle,
    freeCores,
    // Keep at least 20% idle as the target. On an eight-core VM, one active
    // finite job with one worker is about 12.5% of total CPU capacity.
    finiteWorkSlots: freeCores >= 2 + cores * 0.2 ? 2 : 1,
    // Build tool pools stay serial even when short finite checks may share idle headroom.
    buildMaxProcs: 1,
  };
}

async function getCpuWorkCapacity() {
  const override = process.env.AGLIT_CPU_IDLE_PERCENT_OVERRIDE;
  if (override !== undefined && override !== '') {
    return capacityFromIdlePercent(override);
  }
  let capacity;
  try {
    const load = await require('systeminformation').currentLoad();
    capacity = capacityFromIdlePercent(load.currentLoadIdle, load.cpus?.length);
  } catch {
    // A missing CPU metric limits concurrency to one; work remains serial.
    capacity = capacityFromIdlePercent(0);
  }
  return capacity;
}

module.exports = { capacityFromIdlePercent, getCpuWorkCapacity };
