import type { ReleaseReceipt } from '../../../../../../scripts/deploy/github-package-contract.cjs';
const registry = require('../../../../../../scripts/deploy/npm-runtime-readiness.cjs');
const contract = require('../../../../../../scripts/deploy/npm-runtime-contract.cjs');
const cli = require('../../../../../cli/src/runtime-download.cjs');

/** One acquisition contract for the updater and independent native admission. */
export async function npmDesktopRelease(platform: 'mac' | 'win', selector: string) {
  const selected = await registry.qualifiedVersion(platform, selector);
  const attestation = await registry.manifest(selected.runtimeVersion + '.qualification');
  if (attestation?.dist.integrity !== selected.qualificationIntegrity) throw new Error('Runtime qualification changed');
  const proof = contract.qualification(attestation.aglitRuntimeQualification);
  const manifest = await registry.manifest(selected.runtimeVersion);
  if (!manifest || manifest.dist.integrity !== proof.packages.at(-1).integrity) throw new Error('Runtime descriptor integrity differs');
  const descriptor = contract.descriptor(JSON.parse((await cli.packageFile(manifest, 'runtime/desktop-runtime.json', 128 * 1024)).toString('utf8')));
  if (descriptor.platform !== platform || descriptor.sourceCommit !== proof.sourceCommit || descriptor.version !== proof.inspection.version ||
      ['name', 'size', 'sha256', 'sha512'].some(key => descriptor.archive[key] !== proof.archive[key]) ||
      descriptor.chunks.length !== proof.packages.length - 1) throw new Error('Runtime descriptor differs from native qualification');
  const parts = [];
  for (const [index, part] of descriptor.chunks.entries()) {
    const item = await registry.manifest(part.version);
    if (!item || item.dist.integrity !== proof.packages[index]?.integrity || item.version !== proof.packages[index]?.version) throw new Error('Runtime part qualification differs');
    parts.push(item);
  }
  const receipt: ReleaseReceipt = proof.inspection;
  const asset = receipt.assets.find(row => row.name.endsWith('.zip'));
  if (!asset) throw new Error('Qualified Desktop ZIP unavailable');
  return {receipt, asset, npm: {descriptor, parts},
    packageUrl: `https://www.npmjs.com/package/@aglit-ai/cli/v/${selected.runtimeVersion}`};
}

export async function downloadPublicDesktopRelease(release: Awaited<ReturnType<typeof npmDesktopRelease>>, destination: string, onProgress: (received: number) => void) {
  await cli.downloadArchive({...release.npm, destination, onProgress});
}
export const desktopRuntimeParts = cli.archiveParts;
