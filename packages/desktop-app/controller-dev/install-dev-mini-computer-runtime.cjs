#!/usr/bin/env node
'use strict';
// Local development only. A Host started with `start-mac-host.cjs --cli-setup`
// gives its mini computer the published runtime, so a runtime change could
// only be checked after a release. This hands a runtime built on this Mac to
// the mini computer of one Host development profile and has the mini
// computer's own CLI activate it (the `aglit update --build` path): the same signature
// and build checks, native handoff and rollback as a published update.
//
//   (cd packages/desktop-app && AGLIT_PACKAGE_CD_SOURCE_COMMIT=$(git rev-parse HEAD) pnpm run build:production)
//   node packages/desktop-app/controller-dev/install-dev-mini-computer-runtime.cjs \
//     --profile-id <development profile> --build-receipt <built-package-receipt.json>
//
// The build prints its output directory `.../github-build-<id>/artifacts`; its
// receipt is ~/.aglit-ai/pipelines/release-artifacts/.package-operations-desktop-app/<id>/built-package-receipt.json.
// Build from a clean local commit: the version comes from the commit count and
// the mini computer only moves to a higher version. This only reaches a mini
// computer recorded by a development profile, never the installed Host's.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const {execFileSync, spawnSync} = require('node:child_process');

function fail(message) { console.error(message); process.exit(1); }
const args = process.argv.slice(2), option = name => { const at = args.indexOf(name); return at < 0 ? undefined : args[at + 1]; };
const profileId = option('--profile-id'), receiptArgument = option('--build-receipt');
if (process.platform !== 'darwin') fail('This runs on the Mac that hosts the development mini computer.');
if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(profileId || '') || !receiptArgument)
  fail('Use --profile-id <development profile> --build-receipt <built-package-receipt.json>.');

// The CLI accepts only a completed, signed, Production-identity Mac build.
const receipt = fs.realpathSync(path.resolve(receiptArgument)), capsule = path.dirname(receipt), id = path.basename(capsule);
const operations = '.aglit-ai/pipelines/release-artifacts/.package-operations-desktop-app';
if (receipt !== path.join(os.homedir(), operations, id, 'built-package-receipt.json') || !/^[a-f0-9-]{36}$/.test(id))
  fail('--build-receipt must be the built-package-receipt.json of a build made on this Mac.');
const built = JSON.parse(fs.readFileSync(receipt, 'utf8'));
const zip = built.assets?.find(asset => asset.name === 'Aglit.AI-' + built.version + '-mac-arm64.zip');
if (built.platform !== 'mac' || built.aglitDesktopEnvironment || !zip || !/^[a-f0-9]{64}$/.test(zip.sha256 || '') || !path.isAbsolute(built.directory || ''))
  fail('That is not a Production-identity Mac build. Build it with pnpm run build:production in packages/desktop-app.');
const archive = path.join(built.directory, zip.name);
if (!fs.existsSync(archive)) fail('The built archive is gone: ' + archive);

const host = path.join(os.homedir(), 'Library/Containers/ai.aglit.mobile/Data/Library/Application Support/Aglit Customer Host');
const record = path.join(host, 'Development Profiles', profileId, 'controller-setup-v1/customer-mac-store-guest-v1.json');
if (!fs.existsSync(record)) fail('That development profile has no mini computer yet. Start it with start-mac-host.cjs --cli-setup first.');
const guest = JSON.parse(fs.readFileSync(record, 'utf8')).current;
if (!/^[0-9a-f-]{36}$/.test(guest?.nativeVmId || '')) fail('The development profile does not name its mini computer.');
const vm = path.join(host, 'store-native-vms', guest.nativeVmId);
const mac = JSON.parse(fs.readFileSync(path.join(vm, 'configuration.json'), 'utf8')).macAddress;
// arp prints each octet without its leading zero.
const octets = String(mac).toLowerCase().split(':').map(part => part.replace(/^0/, '')).join(':');
const address = /\(([0-9.]+)\) at ([0-9a-f:]+)/g, table = execFileSync('/usr/sbin/arp', ['-an'], {encoding: 'utf8'});
let ip; for (let match; (match = address.exec(table));) if (match[2] === octets) ip = match[1];
if (!ip) fail('The development mini computer is not running. Open the development Host and start it.');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-dev-runtime-'));
process.on('exit', () => fs.rmSync(work, {recursive: true, force: true}));
const known = path.join(work, 'known_hosts'); fs.copyFileSync(path.join(vm, 'known_hosts'), known);
const alias = fs.readFileSync(known, 'utf8').split(/\s/)[0];
const ssh = ['-o', 'ConnectTimeout=10', '-o', 'UserKnownHostsFile=' + known, '-o', 'HostKeyAlias=' + alias,
  '-o', 'StrictHostKeyChecking=yes', '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-i', path.join(vm, 'identity')];
const quote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";
function inGuest(script, environment = {}) {
  const exported = Object.entries(environment).map(([key, value]) => 'export ' + key + '=' + quote(value) + '\n').join('');
  const result = spawnSync('/usr/bin/ssh', [...ssh, 'admin@' + ip, 'bash -s'], {input: exported + script, encoding: 'utf8', timeout: 1800000, maxBuffer: 16 * 1024 * 1024});
  if (result.status !== 0) fail('The mini computer refused the step:\n' + ((result.stderr || '') + (result.stdout || '')).trim().split('\n').slice(-12).join('\n'));
  return result.stdout;
}
function copy(file, target) {
  const copied = spawnSync('/usr/bin/scp', [...ssh, '-q', file, 'admin@' + ip + ':' + target], {encoding: 'utf8', timeout: 1800000});
  if (copied.status !== 0) fail('Could not copy ' + path.basename(file) + ' into the mini computer:\n' + copied.stderr);
}

// The CLI reads the receipt and its operation record from the same place in
// the mini computer's own home, and the archive from the directory they name.
const incoming = '/tmp/aglit-dev-build-' + crypto.randomBytes(6).toString('hex');
inGuest('set -e; umask 077; mkdir "$INCOMING"', {INCOMING: incoming});
copy(receipt, incoming + '/built-package-receipt.json');
copy(path.join(capsule, 'operation.json'), incoming + '/operation.json');
copy(archive, incoming + '/' + zip.name);
const output = inGuest(String.raw`
set -e; umask 077
CAPSULE="$HOME/$OPERATIONS/$ID"
mkdir -p "$CAPSULE"
# The receipt names the build Mac's own output directory; give the CLI the archive at that path.
sudo -n /bin/sh -c 'umask 022; mkdir -p "$1"; d="$1"; while [ "$d" != / ]; do chmod a+rx "$d"; d=$(dirname "$d"); done' sh "$DIRECTORY"
sudo -n chown "$(id -u)" "$DIRECTORY"
cleanup() { rm -rf "$INCOMING" "$DIRECTORY/$ZIP"; }
trap cleanup EXIT
[ "$(shasum -a 256 "$INCOMING/$ZIP" | cut -c1-64)" = "$ZIP_SHA256" ] || { echo "Runtime archive changed in transit" >&2; exit 1; }
mv "$INCOMING/built-package-receipt.json" "$INCOMING/operation.json" "$CAPSULE/"; mv "$INCOMING/$ZIP" "$DIRECTORY/$ZIP"
ROOT="$HOME/Library/Application Support/Aglit Customer Guest/cli-installation"
NODE=$(/usr/bin/python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))["nodeExecutable"])' "$ROOT/cli-startup.json")
CLI=$(/usr/bin/python3 -I -c 'import json,sys;print(json.load(open(sys.argv[1]))["current"]["directory"])' "$ROOT/cli-installation.json")
# The mini computer's background updater holds the same lock while it checks npm; wait for it.
for attempt in $(seq 1 60); do
  # The mini computer's command entry has no --build option, so call the same update function directly.
  if AGLIT_CLI_MINI_COMPUTER=1 "$NODE" -e 'require(process.argv[1]).updateFromBuild(process.argv[2]).then(result=>console.log(JSON.stringify(result)),error=>{console.error("aglit: "+error.message);process.exit(1)})' \
      "$CLI/node_modules/@aglit-ai/cli/src/updates.cjs" "$CAPSULE/built-package-receipt.json" 2>"$INCOMING/error"; then exit 0; fi
  grep -q "An update is already running" "$INCOMING/error" || { cat "$INCOMING/error" >&2; exit 1; }
  sleep 10
done
echo "The mini computer's own update did not finish within ten minutes" >&2; exit 1
`, {INCOMING: incoming, OPERATIONS: operations, ID: id, DIRECTORY: built.directory, ZIP: zip.name, ZIP_SHA256: zip.sha256});
process.stdout.write(output.trim().split('\n').slice(-3).join('\n') + '\n');
