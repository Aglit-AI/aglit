import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import packageManager from '../../../scripts/deploy/native-package-manager.cjs';
import { packageRoot, pagesTargets, releaseRevision, snapshotPagesBuild, assertBuildUnchanged, verifyPagesPublication } from './verify-deploy-build.mjs';

function run(executable, args) {
  return new Promise((accept, reject) => {
    const child = spawn(executable, args, { cwd: packageRoot, stdio: 'inherit', shell: false });
    child.once('error', () => reject(new Error('Web deployment command could not start.')));
    child.once('close', code => code === 0 ? accept() : reject(new Error('Web deployment command failed; preserve its original outcome before retry.')));
  });
}

async function main() {
  if (process.argv.length !== 2) throw new Error('Run pnpm run build, then pnpm run deploy without additional arguments.');
  const revision = releaseRevision();
  // Freeze both sites before either upload can change production.
  const snapshots = pagesTargets.map(target => snapshotPagesBuild(target, revision));
  const pnpm = packageManager.nativePackageManager('pnpm');
  await run(pnpm.executable, [...pnpm.args, 'run', 'security-scan']);
  const publications = await Promise.allSettled(snapshots.map(async snapshot => {
    assertBuildUnchanged(snapshot);
    const target = snapshot.target;
    await run(process.execPath, [resolve(packageRoot, '../../scripts/deploy/with-cloudflare-token.mjs'), '--', 'wrangler', 'pages', 'deploy', target.directory, '--project-name=' + target.project, '--branch=main', '--commit-dirty']);
    await verifyPagesPublication(snapshot);
    assertBuildUnchanged(snapshot);
  }));
  // Both independent uploads must close before this command can finish, even
  // when one fails. A retry must never overlap a surviving publication.
  const failed = publications.find(publication => publication.status === 'rejected');
  if (failed) throw failed.reason;
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
