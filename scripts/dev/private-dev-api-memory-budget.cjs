'use strict';
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {processTree} = require('./private-dev-api-socket-budget.cjs');

const run = promisify(execFile);
const MEMORY_LIMIT_MIB = 1280;
const MEMORY_SAMPLE_INTERVAL_MS = 120_000;
const UNIT_IN_MIB = {B: 1 / 1048576, K: 1 / 1024, M: 1, G: 1024, T: 1048576};

async function readWorkerFootprints(rootPid) {
  // The OpenOrange CLI starts a Node runner. Restrict samples to this
  // backend's descendants so the independent storage engine is excluded.
  const pids = (await processTree(rootPid)).slice(1);
  if (pids.length === 0) return [];
  const {stdout} = await run('/usr/bin/top', [
    '-l', '1', '-stats', 'pid,command,mem', ...pids.flatMap(pid => ['-pid', String(pid)]),
  ], {encoding: 'utf8', timeout: 30_000});
  return stdout.split('\n').flatMap(row => {
    const match = /^\s*(\d+)\s+(?:node|workerd)\s+(\d+(?:\.\d+)?)([BKMGT])(?:[+-])?\s*$/.exec(row);
    return match ? [{pid: Number(match[1]), footprintMiB: Number(match[2]) * UNIT_IN_MIB[match[3]]}] : [];
  });
}

function createPrivateDevApiMemoryBudget(limitMiB = MEMORY_LIMIT_MIB) {
  let previouslyOverBudget = new Set();
  return {
    observe(footprints) {
      const overBudget = footprints.filter(({footprintMiB}) => footprintMiB >= limitMiB);
      const exceeded = overBudget.find(({pid}) => previouslyOverBudget.has(pid));
      previouslyOverBudget = new Set(overBudget.map(({pid}) => pid));
      return exceeded ? {...exceeded, limitMiB} : undefined;
    },
  };
}

module.exports = {createPrivateDevApiMemoryBudget, readWorkerFootprints, MEMORY_SAMPLE_INTERVAL_MS};
