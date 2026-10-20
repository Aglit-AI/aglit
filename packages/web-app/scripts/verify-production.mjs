import { pagesTargets, releaseRevision, snapshotPagesBuild, assertBuildUnchanged, verifyPagesPublication } from './verify-deploy-build.mjs';

async function main() {
  if (process.argv.length !== 2) throw new Error('Run deploy:verify-production without additional arguments.');
  const revision = releaseRevision();
  // Freeze both retained sites before any request. No upload, provider token or
  // build command participates in this separately retryable verification stage.
  const snapshots = pagesTargets.map(target => snapshotPagesBuild(target, revision));
  for (const snapshot of snapshots) {
    assertBuildUnchanged(snapshot);
    await verifyPagesPublication(snapshot);
  }
  // Check both again after all network reads, including the first site's bytes
  // while the second site was being verified.
  for (const snapshot of snapshots) assertBuildUnchanged(snapshot);
  console.log(`[web-verification] Both production sites match retained entry content at ${revision}.`);
}

main().catch(() => {
  console.error('Web production verification failed; preserve the admitted source, retained builds and deployment outcome before retry.');
  process.exitCode = 1;
});
