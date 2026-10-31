'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const compiled = require('../deploy/ios-compiled-resources.cjs');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const sameIdentity = (a, b) => ['ino', 'dev', 'mode', 'uid', 'nlink'].every(key => a[key] === b[key]);
function directory(value) {
  const stat = fs.lstatSync(value);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || stat.mode & 0o022 || fs.realpathSync(value) !== value) throw Error('Original owned device-build directory required: ' + value);
  return stat;
}
function read(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || stat.nlink !== 1 || stat.size > 32 * 1024 * 1024) throw Error('Original owned native resource file required: ' + file);
  return { bytes: fs.readFileSync(file), stat };
}
function unchanged(file, expected) {
  const current = read(file);
  if (!sameIdentity(current.stat, expected.stat) || !current.bytes.equals(expected.bytes)) throw Error('Native resource input changed; preserved: ' + file);
}
function rubyRuntime(env) {
  const pod = execFileSync('which', ['pod'], { env, encoding: 'utf8' }).trim();
  const wrapper = fs.readFileSync(pod, 'utf8').match(/GEM_HOME="([^"]+)" exec "([^"]+)"/);
  const launcher = wrapper ? wrapper[2] : pod;
  const interpreter = fs.readFileSync(launcher, 'utf8').split('\n')[0].replace(/^#!/, '').trim();
  if (!path.isAbsolute(interpreter) || !fs.existsSync(interpreter)) throw Error('Supported CocoaPods Ruby runtime required');
  return { interpreter, env: { ...env, ...(wrapper ? { GEM_HOME: wrapper[1] } : {}) } };
}

// React Native's Hermes replacement script writes these two known outputs in
// PROJECT_DIR. Retain one fixed, content-verified Pipeline copy; never remove an
// unknown reservation entry or let build products weaken source-file guards.
function retainBuildOutputs(reserved, buildDirectory) {
  const base = ['Pods.xcodeproj', 'original-source.json', 'prepared-state.json'];
  const extras = fs.readdirSync(reserved).filter(name => !base.includes(name)).sort();
  if (!extras.length) return;
  if (JSON.stringify(extras) !== JSON.stringify(['.last_build_configuration', 'hermes-engine'])) throw Error('Unknown device resource build output preserved');
  if (read(path.join(reserved, '.last_build_configuration')).bytes.toString() !== 'Release') throw Error('Unexpected Hermes build configuration preserved');
  const inspect = folder => {
    const values = {}, entries = []; let bytes = 0;
    const visit = relative => {
      if (entries.length > 10000) throw Error('Unexpected Hermes output closure');
      const file = path.join(folder, relative), stat = fs.lstatSync(file);
      if (stat.uid !== process.getuid() || stat.mode & 0o022) throw Error('Unowned Hermes output preserved');
      const mode = stat.mode & 0o7777;
      if (stat.isSymbolicLink()) {
        const target = fs.readlinkSync(file), resolved = path.resolve(path.dirname(file), target), boundary = path.join(folder, 'hermes-engine');
        if (path.isAbsolute(target) || !resolved.startsWith(boundary + path.sep)) throw Error('External Hermes output link preserved');
        values[relative] = { kind: 'link', target, mode };
      } else if (stat.isDirectory()) {
        values[relative] = { kind: 'directory', mode };
        for (const name of fs.readdirSync(file).sort()) visit(path.join(relative, name));
      } else if (stat.isFile() && stat.nlink === 1 && stat.size <= 128 * 1024 * 1024) {
        bytes += stat.size; if (bytes > 300 * 1024 * 1024) throw Error('Unexpected Hermes output size');
        values[relative] = { kind: 'file', sha256: hash(fs.readFileSync(file)), mode };
      } else throw Error('Unexpected Hermes build output preserved');
      entries.push({ file, stat });
    };
    for (const name of extras) visit(name);
    return { values, entries };
  };
  const observed = inspect(reserved), archive = path.join(buildDirectory, 'resource-script-outputs');
  if (!fs.existsSync(archive)) {
    fs.mkdirSync(archive, { mode: 0o700 });
    for (const name of extras) fs.renameSync(path.join(reserved, name), path.join(archive, name));
    fs.writeFileSync(path.join(archive, 'manifest.json'), JSON.stringify({ version: 1, outputs: observed.values }) + '\n', { flag: 'wx', mode: 0o600 });
  } else {
    directory(archive);
    if (JSON.stringify(fs.readdirSync(archive).sort()) !== JSON.stringify(['.last_build_configuration', 'hermes-engine', 'manifest.json'])) throw Error('Retained build output archive changed; preserved');
    const admitted = JSON.parse(read(path.join(archive, 'manifest.json')).bytes);
    if (admitted.version !== 1 || JSON.stringify(admitted.outputs) !== JSON.stringify(observed.values) || JSON.stringify(inspect(archive).values) !== JSON.stringify(observed.values)) throw Error('Different Hermes output preserved; retire the original fixed archive before replacing it');
    const again = inspect(reserved);
    if (JSON.stringify(again.values) !== JSON.stringify(observed.values)) throw Error('Hermes build output changed during retention; preserved');
    for (const entry of again.entries) {
      if (!sameIdentity(fs.lstatSync(entry.file), entry.stat)) throw Error('Hermes output identity changed; preserved');
    }
    // Entries are postorder, and every byte/link above matched the retained copy.
    for (const entry of again.entries) { if (entry.stat.isDirectory()) fs.rmdirSync(entry.file); else fs.unlinkSync(entry.file); }
  }
  console.log('Retained verified Hermes script outputs in fixed Pipeline directory');
}

/** Reuse only provenance-checked compiled device images/launch resources. Native
 * code is still compiled and development signed by the caller. No simulator is
 * installed, selected, or launched. Restore after the complete native build. */
function prepareDeviceCompiledResources({ root, configuration, buildDirectory, env = process.env }) {
  if (configuration !== 'Release') return null;
  if (!path.isAbsolute(root) || fs.realpathSync(root) !== root || !path.isAbsolute(buildDirectory)) throw Error('Original absolute source and Pipeline build directory required');
  const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const receipt = compiled.readCompiledResources(root, source, env.AGLIT_IOS_COMPILED_RESOURCES_MANIFEST);
  if (!receipt) return null;
  directory(buildDirectory);
  const relative = path.relative(root, buildDirectory);
  if (!relative.startsWith('..' + path.sep)) throw Error('Device resource metadata must stay in the external Pipeline build directory');
  const ios = path.join(root, 'packages/mobile-app/ios');
  const pods = path.join(ios, 'Pods');
  const linkStat = fs.lstatSync(pods);
  if (!linkStat.isSymbolicLink() || linkStat.uid !== process.getuid()) throw Error('Original shared Pods link required; refusing to replace existing native inputs');
  const linkTarget = fs.readlinkSync(pods);
  const podSourceRoot = fs.realpathSync(pods);
  directory(podSourceRoot);
  const originalProject = path.join(podSourceRoot, 'Pods.xcodeproj/project.pbxproj');
  const sharedProject = read(originalProject);
  const inputs = ['AglitAI.xcodeproj/project.pbxproj', 'AglitAI/Info.plist'].map(name => {
    const file = path.join(ios, name); return { file, original: read(file) };
  });
  const runtime = rubyRuntime(env);
  const resourceScript = fs.readFileSync(path.join(podSourceRoot, 'Target Support Files/Pods-AglitAI/Pods-AglitAI-resources.sh'), 'utf8');
  const release = resourceScript.split('if [[ "$CONFIGURATION" == "Release" ]]; then')[1]?.split('fi')[0];
  if (!release || /EXDevLauncher\.bundle|EXDevMenu\.bundle/.test(release)) throw Error('Debug resource bundles must already be omitted by the Release resource copier');
  const reserved = path.join(buildDirectory, 'device-compiled-resources');
  fs.mkdirSync(reserved, { mode: 0o700 }); // One fixed owner; never evade a retained reservation.
  directory(reserved);
  const podsProjectPath = path.join(reserved, 'Pods.xcodeproj');
  fs.mkdirSync(podsProjectPath, { mode: 0o700 });
  const copy = path.join(podsProjectPath, 'project.pbxproj');
  fs.writeFileSync(copy, sharedProject.bytes, { flag: 'wx', mode: 0o600 });
  const snapshotPath = path.join(reserved, 'original-source.json');
  const snapshotBytes = Buffer.from(JSON.stringify({ version: 1, source, root, originalPodsLink: linkTarget, inputs: inputs.map(input => ({ file: input.file, sha256: hash(input.original.bytes), mode: input.original.stat.mode, base64: input.original.bytes.toString('base64') })) }) + '\n');
  fs.writeFileSync(snapshotPath, snapshotBytes, { flag: 'wx', mode: 0o600 });
  const snapshotIdentity = read(snapshotPath);
  // Resolve file and base-configuration references while the project still has
  // its original source root. Products and SDK references remain build-relative.
  const convert = `require 'xcodeproj'; p=Xcodeproj::Project.open(ARGV[0]); p.files.each{|f| next if ['BUILT_PRODUCTS_DIR','SDKROOT'].include?(f.source_tree) || !f.path; original=f.real_path.to_s; raise 'Nonabsolute Pod source reference' unless original.start_with?('/'); f.path=original; f.source_tree='<absolute>'}; source=File.dirname(ARGV[0]); keys=['INFOPLIST_FILE','GCC_PREFIX_HEADER','CODE_SIGN_ENTITLEMENTS','SWIFT_OBJC_BRIDGING_HEADER']; (p.build_configurations+p.targets.flat_map(&:build_configurations)).each{|c|keys.each{|key|v=c.build_settings[key]; next unless v.is_a?(String) && !v.empty? && !v.start_with?('/') && !v.include?('$(') && !v.include?('$'+'{'); c.build_settings[key]=File.expand_path(v,source)}}; names=['expo-dev-launcher-EXDevLauncher','expo-dev-menu-EXDevMenu']; raise 'Unexpected debug bundle closure' unless p.targets.count{|t|names.include?(t.name)}==2; app=Xcodeproj::Project.open(ARGV[2]); t=app.targets.find{|x|x.name=='AglitAI'}; raise 'Unexpected app resources' unless t && t.resources_build_phase.files.count{|f|['Images.xcassets','SplashScreen.storyboard'].include?(File.basename(f.file_ref.path))}==2; p.save(ARGV[1])`;
  let installed = false, restored = false, podDirectoryStat, projectLinkStat, appliedProject, manifest, reservationStat, preparedState;
  const preparedStatePath = path.join(reserved, 'prepared-state.json');
  const entries = [];
  const assertOwnedLinks = () => {
    if (!sameIdentity(fs.lstatSync(pods), podDirectoryStat) || !fs.lstatSync(pods).isDirectory() || fs.lstatSync(pods).isSymbolicLink()) throw Error('Prepared Pods directory changed; preserved');
    if (JSON.stringify(fs.readdirSync(pods).sort()) !== JSON.stringify([...entries.map(entry => entry.name), 'Pods.xcodeproj'].sort())) throw Error('Prepared Pods entries changed; preserved');
    for (const entry of [...entries, { name: 'Pods.xcodeproj', target: podsProjectPath, stat: projectLinkStat }]) {
      const file = path.join(pods, entry.name), stat = fs.lstatSync(file);
      if (!stat.isSymbolicLink() || !sameIdentity(stat, entry.stat) || fs.readlinkSync(file) !== entry.target) throw Error('Prepared Pod link changed; preserved: ' + entry.name);
    }
  };
  try {
    execFileSync(runtime.interpreter, ['-e', convert, path.dirname(originalProject), podsProjectPath, path.join(ios, 'AglitAI.xcodeproj')], { env: runtime.env, stdio: 'inherit' });
    unchanged(originalProject, sharedProject);
    // No original dependency tree or shared Pods project is modified.
    if (!sameIdentity(fs.lstatSync(pods), linkStat) || fs.readlinkSync(pods) !== linkTarget) throw Error('Original Pods link changed; preserved');
    fs.unlinkSync(pods); fs.mkdirSync(pods, { mode: 0o700 }); installed = true;
    for (const name of fs.readdirSync(podSourceRoot)) {
      if (name === 'Pods.xcodeproj') continue;
      const target = path.join(podSourceRoot, name), destination = path.join(pods, name);
      fs.symlinkSync(target, destination); entries.push({ name, target, stat: fs.lstatSync(destination) });
    }
    fs.symlinkSync(podsProjectPath, path.join(pods, 'Pods.xcodeproj'));
    projectLinkStat = fs.lstatSync(path.join(pods, 'Pods.xcodeproj'));
    podDirectoryStat = fs.lstatSync(pods);
    // All mutating helper paths now point to this worktree or our isolated copy.
    manifest = compiled.applyCompiledResources(root, source, receipt, env);
    for (const input of inputs) input.applied = read(input.file);
    appliedProject = read(copy);
    unchanged(originalProject, sharedProject);
    const identity = stat => Object.fromEntries(['ino', 'dev', 'mode', 'uid', 'nlink'].map(key => [key, stat[key]]));
    const postApply = { version: 1, root, source, receipt, files: [...inputs.map(input => ({ file: input.file, sha256: hash(input.applied.bytes), identity: identity(input.applied.stat) })), { file: copy, sha256: hash(appliedProject.bytes), identity: identity(appliedProject.stat) }], sharedProject: { file: originalProject, sha256: hash(sharedProject.bytes), identity: identity(sharedProject.stat) }, pods: { path: pods, identity: identity(podDirectoryStat), links: [...entries, { name: 'Pods.xcodeproj', target: podsProjectPath, stat: projectLinkStat }].map(entry => ({ name: entry.name, target: entry.target, identity: identity(entry.stat) })) } };
    fs.writeFileSync(preparedStatePath, JSON.stringify(postApply) + '\n', { flag: 'wx', mode: 0o600 });
    preparedState = read(preparedStatePath);
    reservationStat = directory(reserved);
  } catch (error) {
    // A partial preparation must remain reviewable. Do not guess which bytes an
    // interrupted external tool wrote or overwrite a concurrent source change.
    error.message += '; native preparation preserved at ' + reserved + (installed ? ' (temporary Pods links installed)' : '');
    throw error;
  }
  return {
    podsProjectPath, podSourceRoot,
    verify(appPath) {
      if (restored || !path.isAbsolute(appPath)) throw Error('Active prepared device build required');
      assertOwnedLinks(); unchanged(originalProject, sharedProject); unchanged(copy, appliedProject);
      if (JSON.stringify(compiled.readCompiledResources(root, source, receipt.manifest)) !== JSON.stringify(receipt)) throw Error('Compiled resource receipt changed during device build');
      for (const [name, expected] of Object.entries(manifest.files)) {
        if (hash(read(path.join(appPath, name)).bytes) !== expected) throw Error('Built device resource changed: ' + name);
      }
      return { source, ...receipt };
    },
    restore() {
      if (restored) return;
      assertOwnedLinks(); unchanged(originalProject, sharedProject); unchanged(copy, appliedProject); unchanged(snapshotPath, snapshotIdentity); unchanged(preparedStatePath, preparedState);
      const reservationNow = fs.lstatSync(reserved);
      if (['ino', 'dev', 'mode', 'uid'].some(key => reservationNow[key] !== reservationStat[key])) throw Error('Device resource reservation identity changed; preserved');
      retainBuildOutputs(reserved, buildDirectory);
      if (!sameIdentity(fs.lstatSync(reserved), reservationStat) || JSON.stringify(fs.readdirSync(reserved).sort()) !== JSON.stringify(['Pods.xcodeproj', 'original-source.json', 'prepared-state.json'])) throw Error('Device resource reservation changed; preserved');
      if (JSON.stringify(fs.readdirSync(podsProjectPath)) !== JSON.stringify(['project.pbxproj'])) throw Error('Prepared project metadata changed; preserved');
      for (const input of inputs) unchanged(input.file, input.applied);
      for (const input of inputs) { fs.writeFileSync(input.file, input.original.bytes); fs.chmodSync(input.file, input.original.stat.mode & 0o7777); }
      for (const name of [...entries.map(entry => entry.name), 'Pods.xcodeproj']) fs.unlinkSync(path.join(pods, name));
      fs.rmdirSync(pods); fs.symlinkSync(linkTarget, pods);
      fs.unlinkSync(copy); fs.rmdirSync(podsProjectPath); fs.unlinkSync(snapshotPath); fs.unlinkSync(preparedStatePath); fs.rmdirSync(reserved);
      restored = true;
    },
  };
}
module.exports = { prepareDeviceCompiledResources, retainBuildOutputs };
