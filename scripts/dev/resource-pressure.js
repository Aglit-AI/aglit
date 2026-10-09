const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

const BYTE_UNITS = {
  b: 1,
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
  tb: 1024 ** 4,
};

function parseByteAmount(value, defaultUnit = 'b') {
  const match = String(value || '')
    .trim()
    .match(/^([0-9]+(?:\.[0-9]+)?)\s*([kmgt]?b)?$/i);
  if (!match) return 0;
  const unit = (match[2] || defaultUnit).toLowerCase();
  return Number.parseFloat(match[1]) * (BYTE_UNITS[unit] || 1);
}

function parseLinuxMeminfo(content) {
  const values = {};
  for (const line of String(content || '').split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z_()]+):\s+([0-9]+)\s*([kKmMgG]?[bB])?/);
    if (!match) continue;
    values[match[1]] = parseByteAmount(`${match[2]}${match[3] || 'kB'}`);
  }
  const totalBytes = values.MemTotal || 0;
  const availableBytes = values.MemAvailable || values.MemFree || 0;
  const swapTotalBytes = values.SwapTotal || 0;
  const swapFreeBytes = values.SwapFree || 0;
  return {
    totalBytes,
    availableBytes,
    swapTotalBytes,
    swapUsedBytes: Math.max(0, swapTotalBytes - swapFreeBytes),
    compressedBytes: 0,
  };
}

function parseMacVmStat(content, fallbackTotalBytes = 0) {
  const text = String(content || '');
  const pageSizeMatch = text.match(/page size of\s+([0-9]+)\s+bytes/i);
  const pageSize = pageSizeMatch ? Number.parseInt(pageSizeMatch[1], 10) : 4096;
  const pages = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^([^:]+):\s+([0-9.]+)\.?$/);
    if (!match) continue;
    pages[match[1].trim().toLowerCase()] = Number.parseInt(match[2], 10);
  }
  const availablePages =
    (pages['pages free'] || 0) +
    (pages['pages inactive'] || 0) +
    (pages['pages speculative'] || 0);
  // Purgeable pages overlap the VM page-state counts; do not add them twice.
  return {
    totalBytes: fallbackTotalBytes,
    availableBytes: availablePages * pageSize,
    compressedBytes: (pages['pages occupied by compressor'] || 0) * pageSize,
  };
}

function parseMacSwapUsage(content) {
  const text = String(content || '');
  const totalMatch = text.match(/total\s*=\s*([0-9.]+)([KMGT]?)/i);
  const usedMatch = text.match(/used\s*=\s*([0-9.]+)([KMGT]?)/i);
  const toBytes = match => (match ? parseByteAmount(`${match[1]}${match[2] || ''}B`) : 0);
  return {
    swapTotalBytes: toBytes(totalMatch),
    swapUsedBytes: toBytes(usedMatch),
  };
}

function sampleMemoryPressure({
  platform = process.platform,
  osModule = os,
  readFileSync = fs.readFileSync,
  runFileSync = execFileSync,
} = {}) {
  const fallback = {
    totalBytes: osModule.totalmem(),
    availableBytes: osModule.freemem(),
    swapTotalBytes: 0,
    swapUsedBytes: 0,
    compressedBytes: 0,
  };

  try {
    if (platform === 'linux') {
      return {
        ...fallback,
        ...parseLinuxMeminfo(readFileSync('/proc/meminfo', 'utf8')),
      };
    }
    if (platform === 'darwin') {
      const memory = parseMacVmStat(
        runFileSync('vm_stat', [], { encoding: 'utf8', timeout: 1500 }),
        fallback.totalBytes
      );
      const swap = parseMacSwapUsage(
        runFileSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8', timeout: 1500 })
      );
      let memoryPressureLevel;
      try {
        memoryPressureLevel = Number(runFileSync('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { encoding: 'utf8', timeout: 1500 }));
      } catch {
        // Older systems may omit this metric; retain the VM-stat headroom check.
      }
      return { ...fallback, ...memory, ...swap, memoryPressureLevel };
    }
  } catch (error) {
    if (process.env.AGLIT_LOW_RESOURCE_DEBUG === '1') {
      console.error(`[resource-pressure] Falling back to OS memory totals: ${error.message}`);
    }
  }
  return fallback;
}

function evaluateMemoryPressure(sample, thresholds = {}, wasBlocked = false) {
  const totalBytes = Math.max(1, Number(sample.totalBytes) || 1);
  const availableBytes = Math.max(0, Number(sample.availableBytes) || 0);
  const swapTotalBytes = Math.max(0, Number(sample.swapTotalBytes) || 0);
  const swapUsedBytes = Math.max(0, Number(sample.swapUsedBytes) || 0);
  const availableRatio = availableBytes / totalBytes;
  const swapRatio = swapTotalBytes > 0 ? swapUsedBytes / swapTotalBytes : 0;
  const minAvailableBytes = Math.max(0, Number(thresholds.minAvailableBytes) || 0);
  const minAvailableRatio = Math.max(0, Number(thresholds.minAvailableRatio) || 0);
  const maxSwapRatio = Math.min(1, Math.max(0, Number(thresholds.maxSwapRatio) || 1));
  const hysteresisBytes = Math.max(0, Number(thresholds.hysteresisBytes) || 0);
  const swapHysteresis = Math.min(
    maxSwapRatio,
    Math.max(0, Number(thresholds.swapHysteresis) || 0.05)
  );
  const availableByteLimit = minAvailableBytes + (wasBlocked ? hysteresisBytes : 0);
  const availableRatioLimit =
    minAvailableRatio + (wasBlocked ? Math.min(0.1, hysteresisBytes / totalBytes) : 0);
  const swapRatioLimit = maxSwapRatio - (wasBlocked ? swapHysteresis : 0);
  const reasons = [];
  if (availableBytes < availableByteLimit) reasons.push('available-bytes');
  if (availableRatio < availableRatioLimit) reasons.push('available-ratio');
  if (swapTotalBytes > 0 && swapRatio > swapRatioLimit) reasons.push('swap-ratio');
  const blocked = reasons.length > 0;
  const extreme =
    availableBytes < minAvailableBytes * 0.5 ||
    availableRatio < minAvailableRatio * 0.5 ||
    (swapTotalBytes > 0 && swapRatio > Math.min(1, maxSwapRatio + 0.1));
  return {
    blocked,
    extreme,
    reasons,
    availableBytes,
    availableRatio,
    swapRatio,
  };
}

module.exports = {
  evaluateMemoryPressure,
  parseByteAmount,
  parseLinuxMeminfo,
  parseMacSwapUsage,
  parseMacVmStat,
  sampleMemoryPressure,
};
