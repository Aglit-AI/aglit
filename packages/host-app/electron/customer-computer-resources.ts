import fs from 'node:fs';
import os from 'node:os';
import { computerSetupDefaultDiskGB, parseComputerSetupResources, type ComputerSetupResourceOffer } from '../../host-setup-shared/src/contracts/customer-computer-resources';

/** Re-read native capacity immediately before creation; the renderer grants no authority. */
export async function readComputerSetupResources(profile: string): Promise<ComputerSetupResourceOffer> {
  const disk = await fs.promises.statfs(profile);
  const freeGB = Math.floor(disk.bavail * disk.bsize / 1000000000);
  const freeMemoryMiB = Math.floor(os.freemem() / 1048576);
  const minimum = { cpuCount: 2, memoryMiB: 4096, diskGB: 64 };
  const maximum = {
    cpuCount: Math.max(0, Math.min(64, os.cpus().length - 1)),
    memoryMiB: Math.max(0, Math.min(131072, Math.floor((freeMemoryMiB - 2048) / 256) * 256)),
    diskGB: Math.max(0, Math.min(65535, freeGB - 20)),
  };
  const defaults = {
    cpuCount: Math.min(maximum.cpuCount, Math.max(2, Math.floor(os.cpus().length / 4))),
    memoryMiB: Math.min(maximum.memoryMiB, Math.max(4096, Math.floor(freeMemoryMiB / 4 / 1024) * 1024)),
    diskGB: Math.max(minimum.diskGB, Math.min(maximum.diskGB, computerSetupDefaultDiskGB)),
  };
  return { defaults, minimum, maximum };
}
/** Whole GB free where the mini computer is stored, for the setup screen only. */
export async function readHostFreeGB(profile: string): Promise<number | undefined> {
  try { const disk = await fs.promises.statfs(profile); return Math.floor(disk.bavail * disk.bsize / 1000000000); }
  catch { return undefined; }
}
export async function admitComputerSetupResources(profile: string, input?: unknown) {
  const offer = await readComputerSetupResources(profile);
  return parseComputerSetupResources(input === undefined ? offer.defaults : input, offer);
}
