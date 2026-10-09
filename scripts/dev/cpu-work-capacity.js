'use strict';

const os = require('node:os');
const { sampleMemoryPressure } = require('./resource-pressure');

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

function withMemoryCapacity(capacity, sample = sampleMemoryPressure()) {
  const mb = 1024 ** 2;
  const positive = (value, fallback) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
  const reserveBytes = Math.max(
    positive(process.env.AGLIT_LOW_RESOURCE_MIN_AVAILABLE_MB, 3072) * mb,
    sample.totalBytes * positive(process.env.AGLIT_LOW_RESOURCE_MIN_AVAILABLE_RATIO, 0.2)
  );
  const jobBytes = positive(process.env.AGLIT_BUILD_MEMORY_PER_JOB_MB, 2048) * mb;
  const bypass = process.env.AGLIT_LOW_RESOURCE_ALLOW_PRESSURE_BYPASS === '1';
  const underKernelPressure = Number(sample.memoryPressureLevel) > 1;
  const memorySlots = bypass ? 2 : underKernelPressure ? 0 : Math.max(0, Math.min(2, Math.floor((sample.availableBytes - reserveBytes) / jobBytes)));
  return {
    ...capacity,
    finiteWorkSlots: Math.min(capacity.finiteWorkSlots, memorySlots),
    memoryBlocked: memorySlots === 0,
    memoryPressureLevel: sample.memoryPressureLevel,
    availableMemoryMb: Math.round(sample.availableBytes / mb),
    requiredMemoryMb: Math.ceil((reserveBytes + jobBytes) / mb),
  };
}

async function getCpuWorkCapacity() {
  const override = process.env.AGLIT_CPU_IDLE_PERCENT_OVERRIDE;
  if (override !== undefined && override !== '') {
    return withMemoryCapacity(capacityFromIdlePercent(override));
  }
  let capacity;
  try {
    const load = await require('systeminformation').currentLoad();
    capacity = capacityFromIdlePercent(load.currentLoadIdle, load.cpus?.length);
  } catch {
    // A missing CPU metric limits concurrency to one; memory admission still applies.
    capacity = capacityFromIdlePercent(0);
  }
  return withMemoryCapacity(capacity);
}

module.exports = { capacityFromIdlePercent, getCpuWorkCapacity };
