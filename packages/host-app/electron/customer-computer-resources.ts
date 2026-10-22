import fs from 'node:fs';
import os from 'node:os';
import { parseComputerSetupResources, type ComputerSetupResourceOffer } from '../../host-setup-shared/src/contracts/customer-computer-resources';

/** Re-read native capacity immediately before creation; the renderer grants no authority. */
export async function readComputerSetupResources(profile: string): Promise<ComputerSetupResourceOffer> {
  const disk = await fs.promises.statfs(profile);
  const freeGB = Math.floor(disk.bavail * disk.bsize / 1000000000);
  const minimum = { cpuCount: 2, memoryMiB: 4096, diskGB: 64 };
  const maximum = {
    cpuCount: Math.max(2, Math.min(64, os.cpus().length - 1)),
    memoryMiB: Math.max(4096, Math.min(131072, Math.floor(os.totalmem() / 1048576) - 2048)),
    diskGB: Math.max(64, Math.min(65535, freeGB - 10)),
  };
  const defaults = {
    cpuCount: Math.min(maximum.cpuCount, Math.max(2, Math.floor(os.cpus().length / 4))),
    memoryMiB: Math.min(maximum.memoryMiB, Math.max(4096, Math.floor(os.totalmem() / 1048576 / 4 / 256) * 256)),
    diskGB: Math.min(maximum.diskGB, Math.max(64, Math.floor(freeGB / 4))),
  };
  return { defaults, minimum, maximum };
}
export async function admitComputerSetupResources(profile: string, input?: unknown) {
  const offer = await readComputerSetupResources(profile);
  return parseComputerSetupResources(input === undefined ? offer.defaults : input, offer);
}
