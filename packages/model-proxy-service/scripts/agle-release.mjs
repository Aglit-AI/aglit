// Agle's Production tunnel terminates at a loopback listener on this physical host.
import { importBuild } from './build-handoff.mjs';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const [operation, ...extra] = process.argv.slice(2);
if (extra.length || !['check', 'promote'].includes(operation)) throw Error('Expected check or promote');
if (homedir() !== '/Users/allen' || execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], {encoding:'utf8'}).trim() !== 'Agle') {
  throw Error('Agle model release requires the registered physical host');
}
// Concurrent package builds briefly raise pressure on Agle. Wait before
// collecting any release evidence or promoting. The deployment still checks fresh
// pressure, disk, service identity and build custody, including after this wait expires.
{
  const deadline = performance.now() + 5 * 60_000;
  let waiting = false;
  while (performance.now() < deadline) {
    const pressure = execFileSync('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'],
      { encoding: 'utf8', timeout: 5000 }).trim();
    if (pressure === '1') break;
    if (!waiting) console.log('Waiting up to five minutes for normal memory pressure on Agle.');
    waiting = true;
    await delay(15_000);
  }
}
if (process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT) {
  importBuild(fileURLToPath(new URL('../../../', import.meta.url)));
}
const env = { ...process.env, MODEL_PROXY_DEPLOY_HOST: '127.0.0.1', MODEL_PROXY_DEPLOY_USER: 'allen',
  MODEL_PROXY_DEPLOY_SERVICE_DIR: '/Users/allen/aglit-model-proxy-service' };
const deploy = fileURLToPath(new URL('./deploy-package.mjs', import.meta.url));
for (const args of operation === 'check' ? [['--check-agle']] : [[], ['--verify-production']]) {
  execFileSync(process.execPath, [deploy, ...args], {env, stdio:'inherit'});
}
