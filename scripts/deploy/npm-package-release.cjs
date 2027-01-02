'use strict';
// Publish a closed source snapshot as a DIRECTORY. Passing npm an absolute
// tarball path adds that private path to the public _from/_resolved metadata.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {spawnSync} = require('node:child_process');
const {createRequire} = require('node:module');
const {createHash} = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const files = ['README.md', 'bin/aglit.cjs', 'bin/aglit-mini-computer.cjs', 'src/mini-computer-installation.cjs', 'package.json', 'src/application-updates.cjs', 'src/browser-setup.cjs', 'src/control.cjs', 'src/command-groups.cjs', 'src/setup-account.cjs', 'src/setup-readiness.cjs', 'src/ssh.cjs', 'src/ssh-proxy.cjs', 'src/extract.cjs', 'src/installation.cjs', 'src/launcher.cjs', 'src/startup.cjs', 'src/startup-watchdog.cjs', 'src/model-connections.cjs', 'src/native-codex.cjs', 'src/native-codex-harness.cjs', 'src/mac-audio.cjs', 'src/runtime-download.cjs', 'src/environment.cjs', 'src/staging-directory.cjs', 'src/ui.cjs', 'src/update-channels.cjs', 'src/update-worker.cjs', 'src/updates.cjs', 'src/windows-command-shims.cjs', 'src/software-retention.cjs'];
files.push('src/staging-host-recovery.cjs');
files.push('src/devices.cjs', 'src/screen-control.cjs', 'src/screen-control-identity.cjs');
const queueFiles=['src/task-template.cjs','src/task-placement.cjs','src/queue-import.cjs','src/chat-receipts.cjs',
  'src/swarm-report.cjs','src/chat-check.cjs','src/task-workflow.cjs'];
files.push(...queueFiles);
files.push('src/management.cjs', 'src/setup-team.cjs', 'src/setup-repair.cjs');
// updates.cjs verifies, registers and warms a candidate before retiring the
// running Desktop, and records each activation's timing (28cf6dfdeb).
files.push('src/runtime-preparation.cjs', 'src/update-timing.cjs');
// init and setup readiness show Anywhere Access codes through this module.
files.push('src/access-codes.cjs');
// management.cjs runs `chats wait --any` through this module (e40f660221).
files.push('src/chat-attention-wait.cjs');
// Both chat waits reconnect through a Desktop update with this module.
files.push('src/wait-reconnect.cjs');
// management.cjs forwards `chats send` to another computer through this module.
files.push('src/forwarded-chat-message.cjs');
// management.cjs runs `aglit passwords` through this module.
files.push('src/passwords.cjs', 'src/vm.cjs');
// aglit.cjs and aglit-mini-computer.cjs retire a mini computer that a CLI install replaced.
files.push('src/superseded-mini-computer.cjs');
// aglit.cjs setup installs the coding-agent skill through this module.
files.push('src/agent-skills.cjs', 'src/agent-skill.md');
const linuxVmFiles = ['src/linux-vm.py', 'src/linux-build.sh', 'src/linux-prepare.sh'];
files.push(...linuxVmFiles);
// aglit.cjs init records whether an AI coding agent ran setup through this module.
files.push('src/setup-source.cjs');
// ssh.cjs mounts projects through this module, which runs the expect login helper.
const smbProjectFiles = ['src/smb-project-mount.cjs', 'src/smb-project-login.exp'];
files.push(...smbProjectFiles);
const serverFiles = ['src/server.cjs', 'src/server-profile-file.cjs', 'src/server-env.cjs', 'src/server-managed.cjs', 'src/server-tsidp.cjs'];
const consoleRoutes = 'src/console-routes.generated.cjs';
files.push(consoleRoutes);
const optionalServerFiles = ['src/server-open-orange.cjs', 'src/server-topology.cjs'];
files.push(...serverFiles, ...optionalServerFiles);
const installers = ['bin/install.sh', 'bin/install.ps1'];
const vendorFile = 'src/npm-vendors.json';
files.push(...installers, 'LICENSE', 'NOTICE');
// Only these historical closed inventories are supported: the original CLI,
 // the scoped startup owner, and that owner plus the native Codex helper pair.
const featureFiles=new Set([...queueFiles,'src/startup.cjs','src/native-codex.cjs','src/native-codex-harness.cjs','src/software-retention.cjs','src/staging-host-recovery.cjs','src/devices.cjs','src/screen-control.cjs','src/screen-control-identity.cjs','src/management.cjs','src/passwords.cjs','src/vm.cjs','src/setup-team.cjs','src/setup-repair.cjs','src/access-codes.cjs','src/chat-attention-wait.cjs','src/wait-reconnect.cjs','src/agent-skills.cjs','src/agent-skill.md',...serverFiles,...optionalServerFiles,consoleRoutes,...smbProjectFiles,...linuxVmFiles,...installers,'LICENSE','NOTICE']);
function sourceFiles(revision, bootstrap = false){
 const source=path.join(root,'packages/cli');
 let present,modes;
 if(revision){
  const rows=run('git',['ls-tree','-r','--full-tree','-z',revision,'--','packages/cli'],{cwd:root}).split('\0').filter(Boolean);
  modes=new Map();
  for(const row of rows){
   const match=/^([0-7]{6}) blob [a-f0-9]{40}\tpackages\/cli\/(.+)$/.exec(row);
   need(match&&!modes.has(match[2]),'RELEASE_SOURCE_TREE');
   modes.set(match[2],match[1]);
  }
  present=new Set(modes.keys());
 }else{
  present=new Set(['src','bin'].flatMap(dir=>fs.readdirSync(path.join(source,dir)).map(name=>dir+'/'+name)));
 }
 for(const name of ['LICENSE','NOTICE'])if(!revision && fs.existsSync(path.join(source,name)))present.add(name);
 const native=present.has('src/native-codex.cjs')||present.has('src/native-codex-harness.cjs');
 need(!native||present.has('src/startup.cjs')&&present.has('src/native-codex.cjs')&&present.has('src/native-codex-harness.cjs'),'RELEASE_SOURCE_COHORT');
 const screenControl=present.has('src/screen-control.cjs')||present.has('src/screen-control-identity.cjs');
 need(!screenControl||present.has('src/screen-control.cjs')&&present.has('src/screen-control-identity.cjs'),'RELEASE_SOURCE_COHORT');
 need(serverFiles.every(name=>present.has(name))||serverFiles.every(name=>!present.has(name)),'RELEASE_SERVER_COHORT');
 need(installers.every(name=>present.has(name))||installers.every(name=>!present.has(name)),'RELEASE_INSTALLER_COHORT');
 need(smbProjectFiles.every(name=>present.has(name))||smbProjectFiles.every(name=>!present.has(name)),'RELEASE_SOURCE_COHORT');
 need(linuxVmFiles.every(name=>present.has(name))||linuxVmFiles.every(name=>!present.has(name)),'RELEASE_SOURCE_COHORT');
 const selected=files.filter(name=>(!bootstrap||!installers.includes(name))&&(!featureFiles.has(name)||present.has(name)));
 if(modes)need(selected.every(name=>['100644','100755'].includes(modes.get(name))),'RELEASE_SOURCE_TREE');
 return selected;
}
const registry = 'https://registry.npmjs.org/';
// The bare packument is CDN-cached for up to 300 s (cache-control max-age=300),
// so publication readbacks polled a document up to 5 min stale. A unique query
// reaches the registry origin, as npm-runtime-readiness manifest() already does.
const packumentUrl = () => registry + '@aglit-ai%2fcli?readback=' + Date.now();
const privacy = require('./release-privacy-policy.cjs');
function need(value, code) { if (!value) throw Object.assign(Error(code), {code}); }
function run(program, args, options = {}) {
  const label = ['git', 'npm'].includes(program) ? program + ' ' + args[0] : path.basename(String(program));
  if (program === 'npm' && process.platform === 'win32') {
    args = [require('./npm-publishing-client.cjs').entry(path.join(root, 'packages/cli')), ...args];
    program = process.execPath;
  } else if (program === 'npm') {
    args = [require('./npm-publishing-client.cjs').entry(path.join(root, 'packages/cli')), ...args];
    program = process.execPath;
  }
  const start = () => spawnSync(program, args, {encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024**2, stdio: 'pipe', ...options});
  const npmCode = value => /^npm (?:error|ERR!) code ([A-Z][A-Z0-9_]{1,30})\r?$/m.exec(String(value.stderr || ''))?.[1] ??
    /"code":\s*"([A-Z][A-Z0-9_]{1,30})"/.exec(String(value.stdout || ''))?.[1] ?? null;
  let result = start();
  // npm refuses a tag change (E409) while another release saves the same package document.
  // Nothing was changed, and setting a tag twice is harmless, so wait and ask again.
  for (let conflicts = 1; label === 'npm dist-tag' && result.status !== 0 && npmCode(result) === 'E409' && conflicts <= 8; conflicts++) {
    console.warn(JSON.stringify({phase: 'npm-dist-tag-conflict', retry: conflicts}));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000 + Math.floor(Math.random() * 10000));
    result = start();
  }
  if (result.status !== 0 && ['python', 'python3'].includes(program) && args[0] === path.join(__dirname, 'scan-npm-release.py')) {
    const reason = /^npm release privacy rejected: ([a-z-]{1,80})\s*$/.exec(result.stderr || '')?.[1];
    need(false, reason ? 'RELEASE_PRIVACY_' + reason.toUpperCase().replaceAll('-', '_') : 'RELEASE_PRIVACY_INSPECTION_FAILED');
  }
  if (result.error || result.signal || result.status !== 0) {
    // Name the command. The bare code hid a git object the checkout had not fetched.
    // Only local git commands report their own words: network ones can print the remote address.
    const local = /^git (show|rev-parse|rev-list|ls-tree|ls-files|status|cat-file)$/.test(label);
    console.error(JSON.stringify({releaseCommandFailed: {command: label, status: result.status ?? null,
      signal: result.signal ?? null, error: result.error?.code ?? null,
      ...(label.startsWith('npm ') ? {code: npmCode(result)} : {}),
      ...(local ? {detail: String(result.stderr || '').split('\n')[0].slice(0, 200)} : {})}}));
  }
  need(!result.error && !result.signal && result.status === 0, 'RELEASE_COMMAND_FAILED');
  return result.stdout;
}
function stagingVersion(core, revision, platform, iteration) {
  need(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(core) && /^[a-f0-9]{40}$/.test(revision), 'RELEASE_SOURCE_REVISION');
  need(platform === undefined || ['mac','win'].includes(platform), 'RELEASE_STAGING_PLATFORM');
  need(iteration === undefined || platform === undefined && typeof iteration === 'string' && /^(0|[1-9]\d{0,2})$/.test(iteration), 'RELEASE_STAGING_ITERATION');
  return core + '-staging.' + revision.slice(0,12) +
    (platform ? '.' + require('./npm-runtime-contract.cjs').platformKey(platform) : iteration === undefined ? '' : '.' + iteration);
}
function minifyCli(directory, members, version) {
  const fromCli = createRequire(path.join(root, 'packages/cli/package.json'));
  need(fromCli('terser/package.json').version === version, 'RELEASE_CLI_MINIFIER_VERSION');
  const {minify_sync} = fromCli('terser');
  // Published terminal installers recognize the standalone bootstrap by its
  // main guard. Keep that entry readable for already-installed bootstrappers.
  for (const name of members.filter(name => name.endsWith('.cjs') && name !== 'src/runtime-download.cjs')) {
    const file = path.join(directory, name);
    const source = fs.readFileSync(file, 'utf8');
    // Preserve public properties and the exact updater predicate inspected by
    // the privacy scanner. Other modules use safe compression without unsafe
    // assumptions about globals, getters, function arguments or property names.
    const {code} = minify_sync(source, {
      // The mini computer entry returns from Node's CommonJS wrapper.
      parse: {bare_returns: name === 'bin/aglit-mini-computer.cjs'},
      compress: name === 'src/updates.cjs' ? false : {passes: 2},
      mangle: {toplevel: true, reserved: ['need', 'value', 'name']},
      format: {quote_style: 1, comments: /@license|@preserve|^!/i},
    });
    need(typeof code === 'string' && code.length > 0, 'RELEASE_CLI_MINIFIER_OUTPUT');
    fs.writeFileSync(file, code + '\n');
  }
}

function packAndScan(stage, destination, options, manifest, members) {
  const packed = JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--logs-max=0', '--pack-destination', destination], options));
  need(packed.length === 1 && /^[a-z0-9.-]+\.tgz$/.test(packed[0].filename), 'RELEASE_PACK_INVENTORY');
  const artifact = path.join(destination, packed[0].filename);
  const receipt = JSON.parse(run(process.platform === 'win32' ? 'python' : 'python3', [path.join(__dirname, 'scan-npm-release.py'), artifact], {
    input: JSON.stringify({kind: 'aglit-cli-scan-input-v1', privacyPolicy: privacy.readPolicy(), cliMembers: members.map(name => 'package/' + name).sort()}),
  }));
  need(receipt.name === manifest.name && receipt.version === manifest.version && receipt.integrity === packed[0].integrity, 'RELEASE_PACK_BINDING');
  return {artifact, receipt};
}

function prepare(directory, {revision, bootstrap = false, typescript} = {}) {
  need(revision === undefined || /^[a-f0-9]{40}$/.test(revision), 'RELEASE_SOURCE_REVISION');
  const source = path.join(root, 'packages/cli');
  const selectedFiles = sourceFiles(revision, bootstrap);
  if (selectedFiles.includes('src/screen-control-identity.cjs')) {
    const readIdentity = name => revision ? run('git', ['show', revision + ':' + name], {cwd: root}) : fs.readFileSync(path.join(root, name), 'utf8');
    need(readIdentity('packages/cli/src/screen-control-identity.cjs') === readIdentity('packages/desktop-app/shared/screen-control-identity.cjs'), 'RELEASE_SCREEN_CONTROL_IDENTITY_STALE');
  }
  if (selectedFiles.includes('src/native-codex-harness.cjs')) {
    // Verify the same policy for both live-source and closed revision packages.
    const readPolicy = name => revision ? run('git', ['show', revision + ':' + name], {cwd: root}) : fs.readFileSync(path.join(root, name), 'utf8');
    const expectedValidator = require('../sync/sync-native-codex-cli.cjs').render(
      readPolicy('packages/desktop-app/api/src/services/provider/codex-memory-harness.ts'),
      JSON.parse(readPolicy('packages/runtime-api/provider/codex-release.json')), typescript);
    need(readPolicy('packages/cli/src/native-codex-harness.cjs').replace(/\r\n/g, '\n') === expectedValidator, 'RELEASE_NATIVE_CODEX_VALIDATOR_STALE');
  }
  for (const name of selectedFiles) {
    const file = path.join(source, name), stat = fs.lstatSync(file);
    need(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size <= 1024**2, 'RELEASE_SOURCE_FILE');
    const output = path.join(directory, name);
    fs.mkdirSync(path.dirname(output), {recursive: true});
    const bytes = revision ? run('git', ['show', revision + ':packages/cli/' + name], {cwd: root, encoding: null}) : fs.readFileSync(file);
    fs.writeFileSync(output, bytes, {flag: 'wx', mode: name.startsWith('bin/') ? 0o755 : 0o644});
  }
  // Imports of this CLI's own source must resolve in the publication. Syntax
  // checks alone miss a helper that only init loads inside an error handler.
  for (const name of selectedFiles.filter(name => name.endsWith('.cjs'))) {
    const file = path.join(directory, name), resolve = createRequire(file).resolve;
    for (const match of fs.readFileSync(file, 'utf8').matchAll(/\brequire\s*\(\s*(['"])(\.\.?\/[^'"\r\n]+)\1\s*\)/g)) {
      // Source-only development adapters outside packages/cli are not shipped.
      if (!path.resolve(path.dirname(path.join(source, name)), match[2]).startsWith(source + path.sep)) continue;
      let dependency; try { dependency = resolve(match[2]); } catch { need(false, 'RELEASE_LOCAL_MODULE_MISSING'); }
      need(dependency.startsWith(directory + path.sep) && fs.lstatSync(dependency).isFile(), 'RELEASE_LOCAL_MODULE_OUTSIDE_PACKAGE');
    }
  }
  const manifestFile = path.join(directory, 'package.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile));
  const allowed = ['name', 'version', 'description', 'license', 'keywords', 'homepage', 'bugs', 'repository', 'type', 'bin', 'files', 'engines', 'os', 'cpu', 'dependencies', 'devDependencies', 'publishConfig', 'scripts'];
  need(Object.keys(manifest).every(key => allowed.includes(key)) && manifest.name === '@aglit-ai/cli' && /^\d+\.\d+\.\d+$/.test(manifest.version), 'RELEASE_SOURCE_MANIFEST');
  // npm listing links are published as written: admit only the exact public
  // project coordinates, never another host, account or contact.
  need((manifest.keywords === undefined || Array.isArray(manifest.keywords) && manifest.keywords.length <= 16 && manifest.keywords.every(word => typeof word === 'string' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(word))) &&
    (manifest.homepage === undefined || manifest.homepage === 'https://aglit.ai/docs') &&
    (manifest.bugs === undefined || JSON.stringify(manifest.bugs) === '{"url":"https://github.com/Aglit-AI/monorepo/issues"}') &&
    (manifest.repository === undefined || JSON.stringify(manifest.repository) === '{"type":"git","url":"git+https://github.com/Aglit-AI/monorepo.git","directory":"packages/cli"}'), 'RELEASE_SOURCE_MANIFEST_LINKS');
  need(manifest.license === undefined || ['SEE LICENSE IN LICENSE', 'Apache-2.0'].includes(manifest.license), 'RELEASE_LICENSE_UNKNOWN');
  need(manifest.license === undefined || selectedFiles.includes('LICENSE'), 'RELEASE_LICENSE_MISSING');
  need(manifest.os === undefined && manifest.cpu === undefined || JSON.stringify(manifest.os) === '["darwin"]' && JSON.stringify(manifest.cpu) === '["arm64"]' || JSON.stringify(manifest.os) === '["darwin","win32"]' && JSON.stringify(manifest.cpu) === '["arm64","x64"]', 'RELEASE_SUPPORTED_PLATFORMS');
  if (process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT !== undefined) {
    const source = process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT;
    need(/^[a-f0-9]{40}$/.test(source) && run('git', ['rev-parse', 'HEAD'], {cwd: root}).trim() === source, 'RELEASE_SOURCE_REVISION');
    if (!bootstrap) manifest.version = require('./package-release-version.cjs').packageVersion(root, 'cli', source, true);
  }
  if (!bootstrap && require(path.join(directory, 'src/environment.cjs')).runtimeEnvironmentVersion === 1) manifest.aglitDesktopRuntimeEnvironmentsVersion = 1;
  const cliCommand = process.env.AGLIT_CLI_COMMAND || 'aglit';
  need(['aglit', 'aglit-staging'].includes(cliCommand), 'RELEASE_CLI_COMMAND');
  manifest.bin = {[cliCommand]: 'bin/aglit.cjs'};
  delete manifest.scripts;
  delete manifest.devDependencies;
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}
async function pairRuntime(manifest, revision, manifestFile, channel = 'stable', advancePlatform,
  {promotion = false, pairedDesktop = false, productionPlatform} = {}) {
  need(['stable', 'canary', 'staging'].includes(channel), 'RELEASE_RUNTIME_CHANNEL');
  need(advancePlatform === undefined || channel === 'staging' && ['mac', 'win'].includes(advancePlatform) &&
    manifest.bin?.['aglit-staging'] === 'bin/aglit.cjs', 'RELEASE_STAGING_ADVANCE_PLATFORM');
  const contract = require('./npm-runtime-contract.cjs');
  if (productionPlatform) {
    const target = contract.targetFor(productionPlatform);
    need(channel === 'stable' && manifest.os?.length === 1 && manifest.os[0] === target.os &&
      manifest.cpu?.length === 1 && manifest.cpu[0] === target.cpu, 'RELEASE_PLATFORM');
  }
  const platforms = productionPlatform ? [productionPlatform] : manifest.os ? ['mac', 'win'].filter(platform => manifest.os.includes(platform === 'mac' ? 'darwin' : 'win32')) : ['mac'];
  need(platforms.length > 0, 'RELEASE_SUPPORTED_PLATFORMS');
  const readiness = require('./npm-runtime-readiness.cjs');
  const scoped = manifest.aglitDesktopRuntimeEnvironmentsVersion === 1;
  const stagingOnly = Object.hasOwn(manifest.bin || {}, 'aglit-staging');
  need(!scoped || platforms.length === 2 || stagingOnly && channel === 'staging' && platforms.length === 1, 'RELEASE_ENVIRONMENT_PLATFORM_PAIR_REQUIRED');
  if (stagingOnly) {
    need(channel === 'staging' && scoped && Object.keys(manifest.bin).length === 1 && manifest.bin['aglit-staging'] === 'bin/aglit.cjs' &&
      (platforms.length === 2
        ? JSON.stringify(manifest.os) === '["darwin","win32"]' && JSON.stringify(manifest.cpu) === '["arm64","x64"]'
        : advancePlatform === undefined && manifest.os?.length === 1 && manifest.cpu?.length === 1 &&
          manifest.cpu[0] === (platforms[0] === 'mac' ? 'arm64' : 'x64')), 'RELEASE_STAGING_ONLY_MANIFEST');
    need(!Object.hasOwn(manifest, 'aglitDesktopRuntimeVersions') && process.env.AGLIT_CLI_STAGING_RUNTIME_VERSIONS === undefined, 'RELEASE_STAGING_ONLY_PRODUCTION_PINS');
    const identity = require(path.join(path.dirname(manifestFile), 'src/environment.cjs')).current('staging').identity;
    const version = require('./package-release-version.cjs').packageVersion(root, 'desktop-app', revision, true);
    const selected = platforms.map(platform => contract.runtimeVersion(version, platform, undefined, identity));
    let assertPreviousStaging;
    let peerIndex = -1;
    if (advancePlatform !== undefined) {
      peerIndex = platforms.findIndex(platform => platform !== advancePlatform);
      const peerKey = contract.platformKey(platforms[peerIndex]);
      const previous = await readiness.manifest('staging');
      const pins = previous?.aglitDesktopRuntimeEnvironments?.staging;
      need(previous?.name === manifest.name && /^\d+\.\d+\.\d+-staging\.[a-f0-9]{12}(?:\.(?:0|[1-9]\d{0,2}))?$/.test(previous.version) &&
        JSON.stringify(previous.bin) === JSON.stringify(manifest.bin) && JSON.stringify(previous.os) === JSON.stringify(manifest.os) &&
        JSON.stringify(previous.cpu) === JSON.stringify(manifest.cpu) && previous.aglitDesktopRuntimeEnvironmentsVersion === 1 &&
        !Object.hasOwn(previous, 'aglitDesktopRuntimeVersions') && pins && Object.keys(previous.aglitDesktopRuntimeEnvironments).join(',') === 'staging' &&
        Object.keys(pins).sort().join(',') === 'darwin-arm64,win32-x64' && platforms.every(platform => {
          const key = contract.platformKey(platform);
          return typeof pins[key] === 'string' && new RegExp('^\\d+\\.\\d+\\.\\d+-runtime\\.' + key + '\\.environment-staging$').test(pins[key]);
        }), 'RELEASE_STAGING_ADVANCE_BASELINE');
      selected[peerIndex] = pins[peerKey];
      assertPreviousStaging = current => {
        need(current?.version === previous.version && current.dist?.integrity === previous.dist.integrity &&
          current.aglitDesktopRuntimeEnvironments?.staging?.[peerKey] === pins[peerKey], 'RELEASE_STAGING_ADVANCE_BASELINE_CHANGED');
      };
    }
    // Mac Staging closes on npm's upload acknowledgement, so this CLI can start
    // while npm still propagates the runtime metadata. Wait for it (15 s polls,
    // 20 min) only while every failure is unavailability; anything else fails now.
    const propagation = new Set(['NPM_RUNTIME_CHANNEL_UNAVAILABLE', 'NPM_RUNTIME_QUALIFICATION_UNAVAILABLE', 'NPM_RUNTIME_PART_UNAVAILABLE', 'NPM_RUNTIME_REGISTRY_UNAVAILABLE']);
    let results;
    for (const started = Date.now(); ; await new Promise(resolve => setTimeout(resolve, 15000))) {
      results = await Promise.allSettled(platforms.map((platform,index) => readiness.qualifiedVersion(platform, selected[index])));
      const failures = results.filter(result => result.status === 'rejected');
      if (!failures.length || Date.now() - started >= 20 * 60000 ||
        !failures.every(result => propagation.has(result.reason?.code || result.reason?.message))) break;
      console.log(JSON.stringify({phase: 'cli-staging-runtime-propagation', waitingMs: Date.now() - started,
        reasons: failures.map(result => result.reason?.code || result.reason?.message)}));
    }
    const runtimeFailures = results.flatMap((result,index) => result.status === 'fulfilled' ? [] : [{platform:platforms[index],environment:'staging',reason:/^NPM_RUNTIME_[A-Z_]+$/.test(result.reason?.code || result.reason?.message || '') ? (result.reason.code || result.reason.message) : 'NPM_RUNTIME_UNAVAILABLE'}]);
    if (runtimeFailures.length) throw Object.assign(Error('RELEASE_STAGING_RUNTIME_NOT_QUALIFIED'), {code:'RELEASE_STAGING_RUNTIME_NOT_QUALIFIED',runtimeFailures});
    const staging = results.map(result => result.value);
    need(staging.every((runtime,index) => (index === peerIndex || runtime.sourceCommit === revision) && runtime.platform === platforms[index] && runtime.runtimeVersion === selected[index] &&
      runtime.aglitDesktopEnvironment && Object.keys(runtime.aglitDesktopEnvironment).length === Object.keys(identity).length &&
      Object.keys(identity).every(key => runtime.aglitDesktopEnvironment[key] === identity[key])), 'RELEASE_ENVIRONMENT_RUNTIME_SOURCE_MISMATCH');
    manifest.aglitDesktopRuntimeEnvironments = {staging:Object.fromEntries(staging.map(runtime => [runtime.platform === 'mac' ? 'darwin-arm64' : 'win32-x64',runtime.runtimeVersion]))};
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
    return assertPreviousStaging;
  }
  let runtimes;
  if (channel === 'staging') {
    // Immutable selectors only: staging must never move a runtime channel tag.
    let selected;
    try {
      const version = require('./package-release-version.cjs').packageVersion(root, 'desktop-app', revision, true);
      if (pairedDesktop) {
        need(process.env.AGLIT_CLI_STAGING_RUNTIME_VERSIONS === undefined, 'RELEASE_STAGING_RUNTIME_SELECTION');
        selected = Object.fromEntries(platforms.map(platform => [platform, contract.runtimeVersion(version, platform)]));
      } else {
        selected = process.env.AGLIT_CLI_STAGING_RUNTIME_VERSIONS === undefined
          ? Object.fromEntries(platforms.map(platform => [platform, contract.stagingRuntimeVersion(version, platform, revision)]))
          : JSON.parse(process.env.AGLIT_CLI_STAGING_RUNTIME_VERSIONS);
      }
    } catch { need(false, 'RELEASE_STAGING_RUNTIME_SELECTION'); }
    need(selected && !Array.isArray(selected) && Object.keys(selected).sort().join(',') === platforms.slice().sort().join(',') &&
      platforms.every(platform => /^\d+\.\d+\.\d+-runtime\.(darwin-arm64|win32-x64)(?:\.staging\.[a-f0-9]{12})?$/.test(selected[platform] || '') &&
        selected[platform].includes(platform === 'mac' ? '-runtime.darwin-arm64' : '-runtime.win32-x64')), 'RELEASE_STAGING_RUNTIME_SELECTION');
    const results = await Promise.allSettled(platforms.map(platform => readiness.qualifiedVersion(platform, selected[platform], {requireArchives: pairedDesktop})));
    const runtimeFailures = results.flatMap((result, index) => result.status === 'fulfilled' ? [] : [{
      platform: platforms[index], reason: /^NPM_RUNTIME_[A-Z_]+$/.test(result.reason?.code || result.reason?.message || '') ? (result.reason.code || result.reason.message) : 'NPM_RUNTIME_UNAVAILABLE',
    }]);
    if (runtimeFailures.length) throw Object.assign(Error('RELEASE_STAGING_RUNTIME_NOT_QUALIFIED'), {code: 'RELEASE_STAGING_RUNTIME_NOT_QUALIFIED', runtimeFailures});
    runtimes = results.map(result => result.value);
  } else {
    runtimes = channel === 'stable' ? await readiness.assertLatestReady(platforms) : await Promise.all(platforms.map(platform => readiness.ready(platform, 'canary')));
  }
  need(runtimes.every(runtime => runtime.sourceCommit === revision), 'RELEASE_RUNTIME_SOURCE_MISMATCH');
  if (pairedDesktop || promotion) need(runtimes.every(runtime => !runtime.stagingBuildCustody), 'RELEASE_PRODUCTION_NATIVE_INSPECTION_REQUIRED');
  if (pairedDesktop && promotion) {
    const latest = await readiness.assertLatestReady(platforms);
    need(platforms.every((platform, index) =>
      latest[index].platform === platform && latest[index].sourceCommit === revision &&
      latest[index].runtimeVersion === runtimes[index].runtimeVersion &&
      latest[index].archiveSha256 === runtimes[index].archiveSha256),
    'RELEASE_PRODUCTION_RUNTIME_PINS_CHANGED');
  }
  manifest.aglitDesktopRuntimeVersions = Object.fromEntries(runtimes.map(runtime => [contract.platformKey(runtime.platform), runtime.runtimeVersion]));
  if (scoped) {
    const identity = require(path.join(path.dirname(manifestFile), 'src/environment.cjs')).current('staging').identity;
    let staging;
    if (channel === 'staging') {
      const version = require('./package-release-version.cjs').packageVersion(root, 'desktop-app', revision, true);
      const selected = platforms.map(platform => contract.runtimeVersion(version, platform, undefined, identity));
      const results = await Promise.allSettled(platforms.map((platform, index) =>
        readiness.qualifiedVersion(platform, selected[index], {requireArchives: pairedDesktop})));
      const runtimeFailures = results.flatMap((result,index) => result.status === 'fulfilled' ? [] : [{platform:platforms[index],environment:'staging',reason:/^NPM_RUNTIME_[A-Z_]+$/.test(result.reason?.code || result.reason?.message || '') ? (result.reason.code || result.reason.message) : 'NPM_RUNTIME_UNAVAILABLE'}]);
      if (runtimeFailures.length) throw Object.assign(Error('RELEASE_STAGING_RUNTIME_NOT_QUALIFIED'), {code:'RELEASE_STAGING_RUNTIME_NOT_QUALIFIED',runtimeFailures});
      staging = results.map(result => result.value);
    } else staging = await Promise.all(platforms.map(platform => readiness.ready(platform, channel, identity)));
    need(staging.every(runtime => runtime.sourceCommit === revision && runtime.aglitDesktopEnvironment?.environment === 'staging'), 'RELEASE_ENVIRONMENT_RUNTIME_SOURCE_MISMATCH');
    manifest.aglitDesktopRuntimeEnvironments = {staging:Object.fromEntries(staging.map(runtime => [runtime.platform === 'mac' ? 'darwin-arm64' : 'win32-x64',runtime.runtimeVersion]))};
  }
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
}
async function bundleVendors(stage, manifest, revision) {
  const source = 'scripts/deploy/customer-cli-bootstrap-vendors.json';
  const pins = JSON.parse(revision ? run('git', ['show', revision + ':' + source], {cwd: root})
    : fs.readFileSync(path.join(root, source), 'utf8'));
  need(pins.kind === 'aglit-cli-bootstrap-vendors-v1', 'RELEASE_CLI_VENDOR_PINS');
  const entries = Object.entries(pins.packages).filter(([name]) => name !== 'npm');
  need(Object.entries(manifest.dependencies).every(([name, version]) => pins.packages[name]?.version === version),
    'RELEASE_CLI_VENDOR_PINS');
  const {registryArchive} = require(path.join(stage, 'src/runtime-download.cjs'));
  const vendors = await Promise.all(entries.map(async ([name, {version, integrity}]) => {
    need(/^(?:@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]*$/.test(name) && /^\d+\.\d+\.\d+$/.test(version), 'RELEASE_CLI_VENDOR_PINS');
    const tarball = registry + name + '/-/' + name.split('/').pop() + '-' + version + '.tgz';
    const bytes = await registryArchive({tarball, integrity}, 1024 ** 2);
    return [name, {version, integrity, archive: bytes.toString('base64')}];
  }));
  fs.writeFileSync(path.join(stage, vendorFile), JSON.stringify(Object.fromEntries(vendors)) + '\n', {flag: 'wx'});
  manifest.aglitCliVendorBundle = 1;
  fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
}

function registryMetadata(value, manifest, receipt, tag = 'latest') {
  const version = value?.versions?.[manifest.version];
  need(version?.dist?.integrity === receipt.integrity && version.aglitCliVendorBundle === manifest.aglitCliVendorBundle && (tag === null || value['dist-tags']?.[tag] === manifest.version) && require('node:util').isDeepStrictEqual(version.aglitDesktopRuntimeVersions, manifest.aglitDesktopRuntimeVersions) && version.aglitDesktopRuntimeEnvironmentsVersion === manifest.aglitDesktopRuntimeEnvironmentsVersion && require('node:util').isDeepStrictEqual(version.aglitDesktopRuntimeEnvironments, manifest.aglitDesktopRuntimeEnvironments), 'RELEASE_REGISTRY_INTEGRITY');
  need(!('_from' in version) && !('_resolved' in version), 'RELEASE_PRIVATE_REGISTRY_PATH');
  need(version._npmUser && Object.keys(version._npmUser).sort().join(',') === 'email,name' && version._npmUser.name === 'aglit-ai-dev' && version._npmUser.email === 'developers@aglit.ai', 'RELEASE_PUBLISHER_IDENTITY');
  for (const person of [...(value.maintainers || []), ...(version.maintainers || [])]) {
    need(person && Object.keys(person).sort().join(',') === 'email,name' && person.name === 'aglit-ai-dev' && person.email === 'developers@aglit.ai', 'RELEASE_PUBLISHER_IDENTITY');
  }
  privacy.assertPrivateIdentityAbsent(JSON.stringify({version, maintainers: value.maintainers, readme: value.readme}));
  const publicVersion = {...version}; delete publicVersion._npmUser; delete publicVersion.maintainers;
  // npm's exact package ID and source-checked aliases are coordinates, not
  // contacts. Validate their complete syntax and identity before removing only
  // those fields from the generic byte scan; raw private-identity checks above remain.
  need(version.name === '@aglit-ai/cli' && version.version === manifest.version, 'RELEASE_REGISTRY_IDENTITY');
  if (Object.hasOwn(publicVersion, '_id')) {
    need(publicVersion._id === '@aglit-ai/cli@' + manifest.version, 'RELEASE_REGISTRY_IDENTITY');
    delete publicVersion._id;
  }
  for (const field of ['dependencies', 'optionalDependencies']) {
    if (!Object.hasOwn(publicVersion, field)) continue;
    const expected = manifest[field];
    need(publicVersion[field] && typeof publicVersion[field] === 'object' && !Array.isArray(publicVersion[field]) &&
      expected && typeof expected === 'object' && !Array.isArray(expected) &&
      Object.keys(publicVersion[field]).sort().join(',') === Object.keys(expected).sort().join(',') &&
      Object.entries(publicVersion[field]).every(([name,spec]) => typeof spec === 'string' && spec === expected[name]), 'RELEASE_REGISTRY_DEPENDENCIES');
    publicVersion[field] = {...publicVersion[field]};
    for (const [name, spec] of Object.entries(publicVersion[field])) {
      if (typeof spec !== 'string' || !spec.startsWith('npm:@aglit-ai/cli@')) continue;
      const alias = /^@aglit-ai\/desktop-runtime-(darwin-arm64|win32-x64|darwin-x64|linux-arm64|linux-x64)(?:-part-(\d{2}))?$/.exec(name);
      const coordinate = /^npm:@aglit-ai\/cli@(\d+\.\d+\.\d+-runtime\.(darwin-arm64|win32-x64|darwin-x64|linux-arm64|linux-x64)(?:\.environment-(?:dev|staging))?(?:\.staging\.[a-f0-9]{12})?)(?:\.part-(\d{2}))?$/.exec(spec);
      need(alias && coordinate && alias[1] === coordinate[2] && alias[2] === coordinate[3], 'RELEASE_REGISTRY_DEPENDENCIES');
      delete publicVersion[field][name];
    }
  }
  require('./host-release-privacy.cjs').assertPublicHostBytes(Buffer.from(JSON.stringify({version: publicVersion, readme: value.readme})));
}
function candidateEvidence(manifest, receipt, sourceCommit) {
  const value = {sourceCommit, version: manifest.version, integrity: receipt.integrity, sha256: receipt.sha256, candidate: true, tag: manifest.version.includes('-staging.')?'staging':'cli-candidate', runtimePins: manifest.aglitDesktopRuntimeVersions, ...(manifest.version.includes('-staging.')?{runtimeEnvironmentPins:manifest.aglitDesktopRuntimeEnvironments}:{})};
  return require('./cli-device-acceptance.cjs').validateCandidate(value);
}
function candidateResult(manifest, receipt, sourceCommit, environment = process.env) {
  const value = candidateEvidence(manifest, receipt, sourceCommit);
  const file = environment.AGLIT_PIPELINE_RESULT_FILE;
  if (file !== undefined) {
    need(typeof file === 'string' && path.isAbsolute(file) && environment.AGLIT_PIPELINE_SOURCE_COMMIT === sourceCommit &&
      environment.AGLIT_PIPELINE_PENDING_RESULT_VERSION === '1' && /^[a-f0-9-]{36}$/.test(environment.AGLIT_PIPELINE_RUN_ID || ''), 'RELEASE_CANDIDATE_RESULT_CONTEXT');
    const files = require('./package-receipt-files.cjs'); files.directory(path.dirname(file), true);
    const previous = files.read(file), bytes = JSON.stringify({version: 1, message: JSON.stringify(value)}) + '\n';
    if (previous) files.replace(file, bytes, previous); else files.exclusive(file, bytes);
  }
  return value;
}
async function registryArchiveAvailable(version, artifact, receipt) {
  const url = new URL(version.dist.tarball);
  need(url.origin === registry.slice(0, -1) && !url.username && !url.password &&
    url.pathname === '/@aglit-ai/cli/-/cli-' + version.version + '.tgz' && !url.search && !url.hash,
    'RELEASE_REGISTRY_ARCHIVE_URL');
  const response = await fetch(url, {redirect: 'error', signal: AbortSignal.timeout(30000)});
  if (response.status === 404 || response.status === 429 || response.status >= 500) {
    await response.body?.cancel();
    return false;
  }
  need(response.ok && response.body, 'RELEASE_REGISTRY_ARCHIVE_READBACK');
  const size = fs.statSync(artifact).size;
  const hash = createHash('sha512');
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    need(bytes <= size, 'RELEASE_REGISTRY_ARCHIVE_SIZE');
    hash.update(chunk);
  }
  need(bytes === size && 'sha512-' + hash.digest('base64') === receipt.integrity,
    'RELEASE_REGISTRY_ARCHIVE_INTEGRITY');
  return true;
}
async function promoteCandidate(value, manifest, receipt, revision, config, options, checked, parent) {
  const staged=manifest.version.includes('-staging.');
  registryMetadata(value, manifest, receipt, staged?null:'cli-candidate');
  const acceptance = await require('./cli-device-acceptance.cjs').admit({sourceRoot: root, source: revision, version: manifest.version, integrity: receipt.integrity, runtimePins: manifest.aglitDesktopRuntimeVersions,...(staged?{runtimeEnvironmentPins:manifest.aglitDesktopRuntimeEnvironments}:{})});
  try {
    await acceptance.verify();
    const intent = path.join(parent, 'promotion-' + manifest.version + '.json');
    if (fs.existsSync(intent)) {
      const previous = JSON.parse(fs.readFileSync(intent, 'utf8'));
      need(previous.sourceCommit === revision && previous.receipt?.integrity === receipt.integrity && previous.accepted === true, 'RELEASE_RETAINED_PROMOTION_UNCERTAIN');
      return;
    }
    const token = require('../dev/deployer-secrets.cjs').readSecretText('npm-publish-token');
    need(/^npm_[A-Za-z0-9_]{20,1000}$/.test(token), 'RELEASE_PUBLISHING_CREDENTIAL');
    fs.writeFileSync(intent, JSON.stringify({...checked, accepted: false}) + '\n', {flag: 'wx', mode: 0o600});
    fs.appendFileSync(config, '//registry.npmjs.org/:_authToken=' + token + '\n');
    await acceptance.verify();
    run('npm', ['dist-tag', 'add', '@aglit-ai/cli@' + manifest.version, 'latest', '--registry', registry, '--logs-max=0', '--json'], options);
    fs.writeFileSync(intent, JSON.stringify({...checked, accepted: true}) + '\n', {mode: 0o600});
    await acceptance.verify();
  } finally { await acceptance.close(); }
}
function stagingRuntimePending(error,revision,environment=process.env){
 const failures=error?.runtimeFailures;
 if(error?.code!=='RELEASE_STAGING_RUNTIME_NOT_QUALIFIED'||!Array.isArray(failures)||!failures.length||failures.length>4||new Set(failures.map(item=>item.platform+':'+(item.environment||'production'))).size!==failures.length||!failures.every(item=>Object.keys(item).every(key=>['platform','environment','reason'].includes(key))&&['mac','win'].includes(item.platform)&&(item.environment===undefined||item.environment==='staging')&&['NPM_RUNTIME_CHANNEL_UNAVAILABLE','NPM_RUNTIME_QUALIFICATION_UNAVAILABLE'].includes(item.reason)))return false;
 const file=environment.AGLIT_PIPELINE_RESULT_FILE;need(typeof file==='string'&&path.isAbsolute(file)&&environment.AGLIT_PIPELINE_PENDING_RESULT_VERSION==='1'&&environment.AGLIT_PIPELINE_SOURCE_COMMIT===revision&&/^[a-f0-9-]{36}$/.test(environment.AGLIT_PIPELINE_RUN_ID||''),'RELEASE_STAGING_BARRIER_CONTEXT');
 const receiptFiles=require('./package-receipt-files.cjs');receiptFiles.directory(path.dirname(file),true);const previous=receiptFiles.read(file),bytes=JSON.stringify({version:1,pending:true,message:JSON.stringify({kind:'aglit-staging-runtime-barrier-v1',sourceCommit:revision,runtimeFailures:failures.map(item=>({platform:item.platform,...(item.environment?{environment:item.environment}:{}),reason:item.reason}))})})+'\n';if(previous)receiptFiles.replace(file,bytes,previous);else receiptFiles.exclusive(file,bytes);return true;
}
async function main() {
  const args = process.argv.slice(2).filter(value => value !== '--');
  const platformFlag = args.indexOf('--platform');
  const releasePlatform = platformFlag >= 0 ? args[platformFlag + 1] : undefined;
  const contract = require('./npm-runtime-contract.cjs');
  const additionalTarget = contract.additionalTargets.includes(releasePlatform);
  if (platformFlag >= 0) { need(additionalTarget || ['mac', 'win'].includes(releasePlatform), 'RELEASE_PLATFORM'); args.splice(platformFlag, 2); }
  need(args.length === 0 || args.length === 1 && ['--check', '--verify', '--candidate', '--staging', '--staging-check', '--staging-verify', '--shared-latest'].includes(args[0]), 'RELEASE_ARGUMENTS');
  const staging = args[0]?.startsWith('--staging') === true;
  let stagingPlatform = process.env.AGLIT_CLI_STAGING_PLATFORM;
  need(stagingPlatform === undefined || staging && ['mac', 'win'].includes(stagingPlatform), 'RELEASE_STAGING_PLATFORM');
  const advancePlatform = process.env.AGLIT_CLI_STAGING_ADVANCE_PLATFORM;
  need(advancePlatform === undefined || staging && stagingPlatform === undefined &&
    ['mac', 'win'].includes(advancePlatform), 'RELEASE_STAGING_ADVANCE_PLATFORM');
  const stagingIteration = process.env.AGLIT_CLI_STAGING_ITERATION;
  need(stagingIteration === undefined || staging && stagingPlatform === undefined && /^(0|[1-9]\d{0,2})$/.test(stagingIteration), 'RELEASE_STAGING_ITERATION');
  const check = args[0] === '--check' || args[0] === '--staging-check';
  const verify = args[0] === '--verify' || args[0] === '--staging-verify';
  const candidate = args[0] === '--candidate';
  // Older installers (e.g. the submitted Host 5.0.101 seed) read only the shared latest tag and its
  // aglitDesktopRuntimeVersions. Republish it from the verified per-platform production lanes.
  const sharedLatest = args[0] === '--shared-latest';
  need(!sharedLatest || releasePlatform === undefined, 'RELEASE_PLATFORM');
  const head = run('git', ['rev-parse', 'HEAD'], {cwd: root}).trim();
  const revision = staging ? process.env.AGLIT_CLI_STAGING_SOURCE_COMMIT || head : head;
  need(/^[a-f0-9]{40}$/.test(revision), 'RELEASE_SOURCE_REVISION');
  let stagingSourceSelection, pairedDesktopPipeline = false;
  const authority=require('./pipeline-publication-source-admission.cjs');
  const supervised=staging&&authority.hasPipelineContext();
  if(supervised){
    const live=authority.supervisedStaging({root,packageName:'cli',platform:process.platform === 'win32' ? 'win' : 'mac',source:revision});
    pairedDesktopPipeline = !live.branch && live.pairedDesktop === true;
    const macBranch = live.branch === 'staging-mac' || live.branch === 'mac';
    const windowsBranch = live.branch === 'staging-windows' || live.branch === 'windows';
    if (macBranch || windowsBranch) {
      need(advancePlatform === undefined && stagingIteration === undefined, 'RELEASE_STAGING_PLATFORM');
      stagingPlatform = macBranch ? 'mac' : 'win';
    }
    const tooling=require('./npm-desktop-runtime-release.cjs').capturePublicationSource(root,revision,process.env.AGLIT_DEPLOY_CONFIG_ROOT||root,false,true);
    stagingSourceSelection={assertUnchanged(){live.assertUnchanged();tooling();}};
  }
  // One platform's production release: its own version and tag, no shared state.
  const productionPlatform = !staging && !check && !verify && !candidate ? releasePlatform : undefined;
  need(releasePlatform === undefined || productionPlatform || staging && !stagingPlatform, 'RELEASE_PLATFORM');
  if (additionalTarget) {
    need(productionPlatform && authority.hasPipelineContext() &&
      process.env.AGLIT_PIPELINE_SOURCE_COMMIT === revision, 'RELEASE_PLATFORM_PIPELINE_REQUIRED');
  }
  if (staging && releasePlatform) stagingPlatform = releasePlatform;
  const platformKey = value => require('./npm-runtime-contract.cjs').platformKey(value);
  const tag = staging ? (stagingPlatform ? 'staging-' + platformKey(stagingPlatform) : 'staging')
    : productionPlatform ? 'latest-' + platformKey(productionPlatform) : candidate ? 'cli-candidate' : 'latest';
  if (sharedLatest) need(tag === 'latest', 'RELEASE_SHARED_TAG');
  // Staging and per-platform production publish a fresh version; shared production promotes a candidate.
  const fresh = staging || Boolean(productionPlatform) || sharedLatest;
  if (staging && !supervised) {
    // Every package byte is read from this pushed revision, so unrelated shared
    // checkout edits are preserved and cannot enter the publication.
    const remote = run('git', ['ls-remote', 'origin', 'refs/heads/dev-swarm'], {cwd: root}).split(/\s/)[0];
    need(/^[a-f0-9]{40}$/.test(remote), 'RELEASE_STAGING_PUSHED_SOURCE_REQUIRED');
    // This checkout was fetched when its run started. A push to dev-swarm since then names a
    // commit it does not hold, and every read of the tooling below failed (2026-12-13, 22:55).
    if (spawnSync('git', ['cat-file', '-e', remote + '^{commit}'], {cwd: root, stdio: 'ignore'}).status !== 0)
      run('git', ['fetch', '--quiet', '--no-tags', 'origin', 'refs/heads/dev-swarm'], {cwd: root});
    stagingSourceSelection = require('./npm-desktop-runtime-release.cjs').stagingSelection(revision);
    stagingSourceSelection.assertUnchanged();
    for (const name of ['npm-package-release.cjs', 'scan-npm-release.py', 'release-privacy-policy.cjs', 'npm-runtime-readiness.cjs', 'npm-runtime-contract.cjs', 'npm-publishing-client.cjs', 'npm-desktop-runtime-release.cjs', 'package-release-version.cjs']) {
      need(fs.readFileSync(path.join(__dirname, name)).equals(run('git', ['show', remote + ':scripts/deploy/' + name], {cwd: root, encoding: null})), 'RELEASE_STAGING_TOOLING_CHANGED');
    }
  }
  if (supervised || !check && !verify && !staging) {
    need(!run('git', ['status', '--porcelain', '--untracked-files=no'], {cwd: root}).trim(), 'RELEASE_CLEAN_SOURCE_REQUIRED');
    for (const name of ['npm-package-release.cjs', 'scan-npm-release.py', 'release-privacy-policy.cjs', 'release.cjs']) {
      run('git', ['ls-files', '--error-unmatch', 'scripts/deploy/' + name], {cwd: root});
    }
  }
  let promotionCandidate;
  if(!staging&&!candidate&&!check&&!productionPlatform&&!sharedLatest&&authority.hasPipelineContext()){const accepted=await require('./cli-device-acceptance.cjs').admit({sourceRoot:root,source:revision});try{await accepted.verify();promotionCandidate=accepted.candidate;}finally{await accepted.close();}}
  const parent = path.join(os.homedir(), '.aglit-ai/pipelines/staging/npm-cli');
  fs.mkdirSync(parent, {recursive: true, mode: 0o700});
  const directory = fs.mkdtempSync(path.join(parent, 'publication-'));
  fs.chmodSync(directory, 0o700);
  const stage = path.join(directory, 'package'); fs.mkdirSync(stage);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_|^node_auth_token$|^npm_token$/i.test(key)));
  const config = path.join(directory, 'npmrc');
  let protectedTags, assertPreviousStaging;
  const verifyMetadata = (value, expectedTag = tag) => {
    stagingSourceSelection?.assertUnchanged();
    registryMetadata(value, manifestForReadback, receiptForReadback, expectedTag);
    if (fresh) need(Object.entries(protectedTags).every(([name, version]) => value['dist-tags']?.[name] === version), 'RELEASE_STAGING_PROTECTED_TAG_CHANGED');
  };
  let manifestForReadback, receiptForReadback;
  try {
    const preparation = check && !staging ? {} : {revision};
    const manifest = prepare(stage, preparation);
    // Production platform tags and shared latest contain only production runtime pins.
    if (productionPlatform || sharedLatest) delete manifest.aglitDesktopRuntimeEnvironmentsVersion;
    if(promotionCandidate?.tag==='staging')manifest.version=promotionCandidate.version;
    if (productionPlatform) {
      const target = contract.targetFor(productionPlatform);
      // Linux is delivered only on CPU-specific tags. Keep the shared CLI
      // limited to the two platforms for which it carries runtime pins.
      if (additionalTarget && target.os === 'linux') manifest.os = ['linux'];
      need((manifest.os || ['darwin']).includes(target.os) && (manifest.cpu || ['arm64']).includes(target.cpu), 'RELEASE_PLATFORM_UNAVAILABLE');
      manifest.os = [target.os]; manifest.cpu = [target.cpu];
      manifest.bin = {aglit: 'bin/aglit.cjs'};
      // Installed clients compare the shared and platform CLI by semver. Give the
      // platform its own minor so the shared compatibility build's doubled patch
      // cannot hide a newer runtime for this OS, even if the other OS finishes first.
      const core = require('./package-release-version.cjs').packageVersion(root, 'cli', revision, true);
      const [major, minor, patch] = core.split('.').map(Number);
      need(minor < 65535, 'RELEASE_PLATFORM_VERSION');
      manifest.version = [major, minor + 1, patch].join('.') +
        '-production.' + revision.slice(0, 12) + '.' + platformKey(productionPlatform);
      fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
    }
    if (sharedLatest) {
      // Pin exactly the runtimes the published per-platform production CLIs pin; each must still be public.
      const lanes = await fetch(packumentUrl(), {signal: AbortSignal.timeout(15000)});
      need(lanes.ok, 'RELEASE_REGISTRY_READBACK');
      const value = await lanes.json(), readiness = require('./npm-runtime-readiness.cjs'), pins = {};
      for (const platform of ['mac', 'win']) {
        const key = platformKey(platform), version = value['dist-tags']?.['latest-' + key];
        if (!version) continue;
        const lane = value.versions?.[version], pin = lane?.aglitDesktopRuntimeVersions?.[key];
        need(new RegExp('^\\d+\\.\\d+\\.\\d+-production\\.[a-f0-9]{12}\\.' + key + '$').test(version) &&
          Object.keys(lane.aglitDesktopRuntimeVersions).join(',') === key &&
          new RegExp('^\\d+\\.\\d+\\.\\d+-runtime\\.' + key + '$').test(pin || ''), 'RELEASE_SHARED_PLATFORM_LANE');
        const runtime = await readiness.manifest(pin);
        need(runtime?.version === pin && await readiness.archiveAvailable(runtime), 'RELEASE_SHARED_RUNTIME_UNAVAILABLE');
        pins[key] = pin;
      }
      const keys = Object.keys(pins);
      need(keys.length > 0, 'RELEASE_SHARED_PINS_REQUIRED');
      manifest.os = keys.map(key => key.split('-')[0]); manifest.cpu = keys.map(key => key.split('-')[1]);
      manifest.bin = {aglit: 'bin/aglit.cjs'};
      // Count platforms published from this source. The second promotion changes
      // the pins even when both platforms were already present in the first set.
      const generation = keys.filter(key =>
        value['dist-tags']['latest-' + key].endsWith('-production.' + revision.slice(0, 12) + '.' + key)
      ).length;
      const versions = require('./package-release-version.cjs'), base = versions.packageVersion(root, 'cli', revision, false);
      const count = Number(run('git', ['rev-list', '--count', revision], {cwd: root}).trim());
      need(Number.isSafeInteger(count) && count > 0 && generation > 0 && generation <= 2, 'RELEASE_SHARED_VERSION');
      manifest.version = versions.continuousVersion(base, 2 * count + generation - 1);
      const latest = value['dist-tags']?.latest;
      // Never upload older shared code over a newer release. The verified platform
      // package remains independently installable while shared publication waits.
      need(!latest || require('../../packages/cli/src/updates.cjs').compareVersions(manifest.version, latest) >= 0,
        'RELEASE_SHARED_TAG_ADVANCED');
      manifest.aglitDesktopRuntimeVersions = pins;
      fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
      const retained = value.versions?.[manifest.version];
      if (retained) {
        // This generation is already public: never republish it; confirm it and make it latest.
        need(require('node:util').isDeepStrictEqual(retained.aglitDesktopRuntimeVersions, pins) && JSON.stringify(retained.os) === JSON.stringify(manifest.os) &&
          JSON.stringify(retained.cpu) === JSON.stringify(manifest.cpu) && JSON.stringify(retained.bin) === JSON.stringify(manifest.bin), 'RELEASE_SHARED_RETAINED_DIFFERS');
        const current = value['dist-tags']?.latest;
        if (current !== manifest.version) {
          need(require('../../packages/cli/src/updates.cjs').compareVersions(manifest.version, current) > 0, 'RELEASE_SHARED_TAG_ADVANCED');
          const token = require('../dev/deployer-secrets.cjs').readSecretText('npm-publish-token');
          need(/^npm_[A-Za-z0-9_]{20,1000}$/.test(token), 'RELEASE_PUBLISHING_CREDENTIAL');
          fs.writeFileSync(config, 'registry=' + registry + '\n//registry.npmjs.org/:_authToken=' + token + '\n', {flag: 'wx', mode: 0o600});
          run('npm', ['dist-tag', 'add', manifest.name + '@' + manifest.version, 'latest', '--registry', registry, '--logs-max=0', '--json'],
            {cwd: stage, env: {...env, NPM_CONFIG_USERCONFIG: config}});
        }
        for (let attempt = 0; attempt < 20; attempt++) {
          const readback = await fetch(packumentUrl(), {signal: AbortSignal.timeout(15000)});
          const after = readback.ok ? await readback.json() : null;
          if (after?.['dist-tags']?.latest === manifest.version) {
            need(['canary', 'staging', 'latest-darwin-arm64', 'latest-win32-x64'].every(name => after['dist-tags'][name] === value['dist-tags'][name]), 'RELEASE_STAGING_PROTECTED_TAG_CHANGED');
            console.log(JSON.stringify({sourceCommit: revision, version: manifest.version, tag: 'latest', runtimePins: pins, published: true, reused: true}));
            return;
          }
          await new Promise(resolve => setTimeout(resolve, 15000));
        }
        need(false, 'RELEASE_SHARED_TAG_READBACK');
      }
    }
    if (staging) {
      const cliCommand = process.env.AGLIT_CLI_COMMAND || (pairedDesktopPipeline ? 'aglit' : 'aglit-staging');
      need(['aglit', 'aglit-staging'].includes(cliCommand), 'RELEASE_CLI_COMMAND');
      manifest.bin = {[cliCommand]: 'bin/aglit.cjs'};
      if (stagingPlatform) {
        const target = stagingPlatform === 'mac' ? { os: 'darwin', cpu: 'arm64' } : { os: 'win32', cpu: 'x64' };
        need((manifest.os || ['darwin']).includes(target.os) && (manifest.cpu || ['arm64']).includes(target.cpu), 'RELEASE_STAGING_PLATFORM_UNAVAILABLE');
        manifest.os = [target.os]; manifest.cpu = [target.cpu];
      }
      manifest.version = stagingVersion(require('./package-release-version.cjs').packageVersion(root, 'cli', revision, true),
        revision, stagingPlatform, stagingIteration);
      fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
    }
    if (staging && !stagingPlatform) need(JSON.stringify(manifest.os) === '["darwin","win32"]' && JSON.stringify(manifest.cpu) === '["arm64","x64"]', 'RELEASE_SHARED_STAGING_PLATFORMS');
    if (!sharedLatest && (!check || staging)) {
      const promoteStaging = promotionCandidate?.tag === 'staging';
      const canonicalPromotion = promoteStaging && Object.values(promotionCandidate.runtimePins)
        .every(version => !/\.staging\.[a-f0-9]{12}$/.test(version));
      try {
        assertPreviousStaging = await pairRuntime(manifest, revision, path.join(stage, 'package.json'),
          staging || promoteStaging ? 'staging' : candidate ? 'canary' : 'stable', advancePlatform,
          {promotion: promoteStaging, pairedDesktop: pairedDesktopPipeline || canonicalPromotion, productionPlatform});
      } catch (error) {
        stagingSourceSelection?.assertUnchanged();
        if (supervised && check && stagingRuntimePending(error, revision)) return;
        throw error;
      }
    }
    if (staging && check) {
      stagingSourceSelection?.assertUnchanged();
      console.log(JSON.stringify({sourceCommit: revision, runtimePins: manifest.aglitDesktopRuntimeEnvironments?.staging, ready: true}));
      return;
    }
    const members = sourceFiles(preparation.revision);
    if (installers.every(name => members.includes(name))) {
      // Pin each terminal installer to this exact version and to the bytes of the
      // bootstrap published beside it (never minified). Sources from before the
      // pin have no empty assignments and stay byte for byte as committed.
      const digest = createHash('sha256').update(fs.readFileSync(path.join(stage, 'src/runtime-download.cjs'))).digest('hex');
      for (const [name, version, sha256] of [['bin/install.sh', "bootstrap_version=''", "bootstrap_sha256=''"],
        ['bin/install.ps1', "$bootstrapVersion = ''", "$bootstrapSha256 = ''"]]) {
        const file = path.join(stage, name), text = fs.readFileSync(file, 'utf8');
        if (!text.includes(version) && !text.includes(sha256)) continue;
        need(text.split(version).length === 2 && text.split(sha256).length === 2, 'RELEASE_INSTALLER_PIN');
        fs.writeFileSync(file, text.replace(version, () => version.slice(0, -1) + manifest.version + "'")
          .replace(sha256, () => sha256.slice(0, -1) + digest + "'"));
      }
      await bundleVendors(stage, manifest, preparation.revision);
      members.push(vendorFile);
    }
    fs.writeFileSync(config, 'registry=' + registry + '\n', {flag: 'wx', mode: 0o600});
    const options = {cwd: stage, env: {...env, NPM_CONFIG_USERCONFIG: config}};
    const original = packAndScan(stage, directory, options, manifest, members);
    const sourceManifest = JSON.parse(preparation.revision
      ? run('git', ['show', preparation.revision + ':packages/cli/package.json'], {cwd: root})
      : fs.readFileSync(path.join(root, 'packages/cli/package.json'), 'utf8'));
    const minifierVersion = sourceManifest.devDependencies?.terser;
    if (minifierVersion) {
      // Preserve byte-for-byte verification for older sources without the pin.
      // Keep the source scan ahead of transformations that can discard comments.
      fs.unlinkSync(original.artifact);
      minifyCli(stage, members, minifierVersion);
    }
    const {artifact, receipt} = minifierVersion ? packAndScan(stage, directory, options, manifest, members) : original;
    if (supervised && !stagingPlatform) candidateEvidence(manifest, receipt, revision);
    if(promotionCandidate?.tag==='staging')need(receipt.integrity===promotionCandidate.integrity&&receipt.sha256===promotionCandidate.sha256&&JSON.stringify(manifest.aglitDesktopRuntimeVersions)===JSON.stringify(promotionCandidate.runtimePins)&&JSON.stringify(manifest.aglitDesktopRuntimeEnvironments)===JSON.stringify(promotionCandidate.runtimeEnvironmentPins),'RELEASE_STAGING_ACCEPTED_BYTES_CHANGED');
    manifestForReadback = manifest; receiptForReadback = receipt;
    const checked = {kind: 'aglit-npm-cli-publication-v1', sourceCommit: revision, directory, artifact, manifest, receipt};
    fs.writeFileSync(path.join(directory, 'checked-package.json'), JSON.stringify(checked) + '\n', {flag: 'wx', mode: 0o600});
    stagingSourceSelection?.assertUnchanged();
    if (check) { console.log(JSON.stringify({...receipt, published: false})); return; }
    need(staging || run('git', ['rev-parse', 'HEAD'], {cwd: root}).trim() === revision, 'RELEASE_SOURCE_CHANGED');
    // Publish the CLI only after the same-source qualified Desktop runtimes.
    async function exposeCanaryCandidate() {
      if (!candidate) return;
      const beforeResponse = await fetch(packumentUrl(), {signal:AbortSignal.timeout(15000)});
      need(beforeResponse.ok, 'RELEASE_REGISTRY_READBACK');
      const before = await beforeResponse.json(); verifyMetadata(before);
      const current = before['dist-tags']?.canary;
      const core = value => /^\d+\.\d+\.\d+$/.test(value || '') ? value.split('.').map(Number) : null;
      const old = core(current), next = core(manifest.version);
      need(next, 'RELEASE_CANDIDATE_VERSION');
      if (current === manifest.version || old && old.some((value,index) => value > next[index] && old.slice(0,index).every((part,i) => part === next[i]))) return;
      const token = require('../dev/deployer-secrets.cjs').readSecretText('npm-publish-token');
      need(/^npm_[A-Za-z0-9_]{20,1000}$/.test(token), 'RELEASE_PUBLISHING_CREDENTIAL');
      fs.appendFileSync(config, '//registry.npmjs.org/:_authToken=' + token + '\n');
      run('npm', ['dist-tag','add',manifest.name + '@' + manifest.version,'canary','--registry',registry,'--logs-max=0'], options);
      const afterResponse = await fetch(packumentUrl(), {signal:AbortSignal.timeout(15000)});
      need(afterResponse.ok, 'RELEASE_REGISTRY_READBACK');
      const after = await afterResponse.json();
      need(after['dist-tags']?.canary === manifest.version && after['dist-tags']?.latest === before['dist-tags']?.latest, 'RELEASE_CANARY_TAG_READBACK');
    }
    // Upload under a separate tag until the anonymous updater can download and
    // verify the package. npm can expose the manifest before the archive.
    const uploadTag = fresh ? tag + '-upload' : tag;
    let registryConfigured = false;
    function authorizePublication() {
      if (registryConfigured) return;
      const token = require('../dev/deployer-secrets.cjs').readSecretText('npm-publish-token');
      need(/^npm_[A-Za-z0-9_]{20,1000}$/.test(token), 'RELEASE_PUBLISHING_CREDENTIAL');
      fs.appendFileSync(config, '//registry.npmjs.org/:_authToken=' + token + '\n');
      registryConfigured = true;
    }
    let previousStagingVersion;
    let registryHasVersion = false;
    let stagingTagRequested = false;
    async function archiveReady(value, polling = false) {
      try {
        return await registryArchiveAvailable(value.versions[manifest.version], artifact, receipt);
      } catch (error) {
        if (polling && error.name === 'TimeoutError') return false;
        throw error;
      }
    }
    async function finishStaging(value, polling = false) {
      verifyMetadata(value, null);
      if (!await archiveReady(value, polling)) return false;
      if (value['dist-tags']?.[tag] !== manifest.version) {
        need(!verify && value['dist-tags']?.[tag] === previousStagingVersion &&
          value['dist-tags']?.[uploadTag] === manifest.version, 'RELEASE_STAGING_TAG_CHANGED');
        if (stagingTagRequested) return false;
        const current = value['dist-tags']?.[tag];
        const {compareVersions} = require('../../packages/cli/src/updates.cjs');
        need(!current || compareVersions(manifest.version, current) > 0, 'RELEASE_STAGING_TAG_ADVANCED');
        if (assertPreviousStaging) assertPreviousStaging(await require('./npm-runtime-readiness.cjs').manifest('staging'));
        authorizePublication();
        stagingSourceSelection?.assertUnchanged();
        run('npm', ['dist-tag', 'add', manifest.name + '@' + manifest.version, tag, '--registry', registry, '--logs-max=0', '--json'], options);
        stagingTagRequested = true;
        return false;
      }
      verifyMetadata(value);
      if (supervised && !stagingPlatform) candidateResult(manifest, receipt, revision);
      console.log(JSON.stringify({...receipt, sourceCommit: revision, tag, runtimePins: manifest.aglitDesktopRuntimeVersions, published: true}));
      return true;
    }
    const existing = await fetch(packumentUrl(), {signal: AbortSignal.timeout(15000)});
    if (existing.ok) {
      const value = await existing.json();
      if (staging) protectedTags = {latest: value['dist-tags']?.latest, canary: value['dist-tags']?.canary, ...(stagingPlatform ? {staging: value['dist-tags']?.staging} : {})};
      if (productionPlatform) protectedTags = {latest: value['dist-tags']?.latest, canary: value['dist-tags']?.canary, staging: value['dist-tags']?.staging};
      if (sharedLatest) protectedTags = {canary: value['dist-tags']?.canary, staging: value['dist-tags']?.staging,
        'latest-darwin-arm64': value['dist-tags']?.['latest-darwin-arm64'], 'latest-win32-x64': value['dist-tags']?.['latest-win32-x64']};
      previousStagingVersion = value['dist-tags']?.[tag];
      registryHasVersion = Boolean(value.versions?.[manifest.version]);
      if (registryHasVersion && fresh) {
        if (verify) verifyMetadata(value);
        if (await finishStaging(value)) return;
      }
      if (registryHasVersion && !fresh) {
        registryMetadata(value, manifest, receipt, null);
        need(await registryArchiveAvailable(value.versions[manifest.version], artifact, receipt), 'RELEASE_REGISTRY_ARCHIVE_READBACK');
        if (!candidate && !verify && value['dist-tags']?.latest !== manifest.version) {
          await promoteCandidate(value, manifest, receipt, revision, config, options, checked, parent);
          const readback = await fetch(packumentUrl(), {signal: AbortSignal.timeout(15000)});
          need(readback.ok, 'RELEASE_REGISTRY_READBACK'); registryMetadata(await readback.json(), manifest, receipt);
        } else verifyMetadata(value);
        if (candidate) { await exposeCanaryCandidate(); candidateResult(manifest, receipt, revision); }
        console.log(JSON.stringify({...receipt, sourceCommit: revision, candidate, tag, runtimePins: manifest.aglitDesktopRuntimeVersions, published: true, reused: true})); return;
      }
    } else need(!fresh && existing.status === 404, 'RELEASE_REGISTRY_READBACK');
    need(!verify || registryHasVersion, 'RELEASE_REGISTRY_VERSION_UNAVAILABLE');
    need(candidate || fresh, 'RELEASE_PAIRED_CANDIDATE_REQUIRED');
    const intentFile = path.join(parent, 'publication-' + manifest.version + '.json');
    if (!registryHasVersion && fs.existsSync(intentFile)) {
      const previous = JSON.parse(fs.readFileSync(intentFile, 'utf8'));
      need(previous.receipt?.integrity === receipt.integrity, 'RELEASE_RETAINED_PUBLICATION_DIFFERS');
      need(previous.accepted === true, 'RELEASE_RETAINED_PUBLICATION_UNCERTAIN');
    } else if (!registryHasVersion) {
      if (fresh) await require('./npm-desktop-runtime-release.cjs').publisherReady();
      if (assertPreviousStaging) assertPreviousStaging(await require('./npm-runtime-readiness.cjs').manifest('staging'));
      authorizePublication();
      fs.writeFileSync(intentFile, JSON.stringify({...checked, accepted: false}) + '\n', {flag: 'wx', mode: 0o600});
      stagingSourceSelection?.assertUnchanged();
      run('npm', ['publish', '.', '--ignore-scripts', '--access', 'public', '--registry', registry, '--tag', uploadTag, '--logs-max=0', '--json'], options);
      fs.writeFileSync(intentFile, JSON.stringify({...checked, accepted: true}) + '\n', {mode: 0o600});
    }
    console.log(JSON.stringify({...receipt, sourceCommit: revision, candidate, tag, runtimePins: manifest.aglitDesktopRuntimeVersions, accepted: true, published: false, availability: 'registry scan pending'}));
    if (!fresh && require('./npm-publication-pending.cjs').retainAcceptedPublication(manifest.name, manifest.version)) return;
    // npm can delay availability while its own scanner runs. Never republish
    // after an accepted upload, or treat acceptance as a passing public check.
    for (let attempt = 0; attempt < 60; attempt++) {
      // One slow or dropped registry read is not a release failure; the
      // accepted upload stays retained and the next attempt reads again.
      let response;
      try { response = await fetch(packumentUrl(), {signal: AbortSignal.timeout(15000)}); }
      catch { await new Promise(resolve => setTimeout(resolve, 15000)); continue; }
      // The fetch deadline also covers the body. Keep publication and tag changes
      // outside the retry handler so a timeout cannot repeat a write.
      let value;
      if (response.ok) {
        try { value = await response.json(); }
        catch (error) { if (error.name !== 'TimeoutError') throw error; }
      } else need(response.status === 404, 'RELEASE_REGISTRY_READBACK');
      if (value?.versions?.[manifest.version]) {
        registryHasVersion = true;
        if (fresh) {
          if (await finishStaging(value, true)) return;
        } else if (await archiveReady(value, true)) {
          verifyMetadata(value);
          if (candidate) { await exposeCanaryCandidate(); candidateResult(manifest, receipt, revision); }
          console.log(JSON.stringify({...receipt, sourceCommit: revision, candidate, tag, runtimePins: manifest.aglitDesktopRuntimeVersions, accepted: true, published: true}));
          return;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 15000));
    }
    const pending = registryHasVersion ? 'RELEASE_REGISTRY_ARCHIVE_PENDING' : 'RELEASE_REGISTRY_SCAN_PENDING';
    throw Object.assign(Error(pending), {code: pending});
  } finally { fs.writeFileSync(config, 'registry=' + registry + '\n', {mode: 0o600}); }
}
module.exports = {stagingVersion, sourceFiles, prepare, registryMetadata, pairRuntime, candidateResult, promoteCandidate, stagingRuntimePending};
if (require.main === module) main().catch(error => { console.error('npm release stopped: ' + (/^RELEASE_[A-Z_]+$/.test(error.code || '') ? error.code : 'RELEASE_UNEXPECTED_ERROR')); if (!/^RELEASE_[A-Z_]+$/.test(error.code || '')) { const at = /\((?:[^()]*\/)?((?:scripts\/deploy|packages)\/[\w./-]+:\d+):\d+\)/.exec(String(error?.stack || ''))?.[1]; const check = /(?:package-evidence-path|package-receipt-files)\.cjs:\d+$/.test(at || '') && /^[A-Za-z][A-Za-z0-9 ;:,.'()-]{0,160}$/.test(String(error?.message || '')) ? error.message : null; console.error(JSON.stringify({unexpected: {name: /^[A-Za-z]{1,40}$/.test(error?.name || '') ? error.name : 'Error', ...(at ? {at} : {}), ...(check ? {check} : {})}})); } if (Array.isArray(error.runtimeFailures) && error.runtimeFailures.length <= 2 && error.runtimeFailures.every(value => (['mac','win'].includes(value.platform) || require('./npm-runtime-contract.cjs').additionalTargets.includes(value.platform)) && /^NPM_RUNTIME_[A-Z_]+$/.test(value.reason))) console.error(JSON.stringify({runtimeFailures:error.runtimeFailures})); process.exitCode = 1; });
