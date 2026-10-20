#!/usr/bin/env node
'use strict';
// Both package targets share this uploader. No wildcard uploads or generated notes.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const {assetNames,releaseAssetNames,updater,parseReceipt}=require('./github-package-contract.cjs');
const root = path.resolve(__dirname, '../..');
const SOURCE_REPO = 'Aglit-AI/monorepo';
function need(value, reason) { if (!value) throw Error(reason); }
function command(program, args, options = {}) {
  return execFileSync(program, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 4 * 1024**2, ...options });
}
function gh(args, options = {}) { return command('gh', args, options); }
function api(route, source = false) { return JSON.parse(gh(['api', route], source && process.env.GITHUB_TOKEN ? {env:{...process.env,GH_TOKEN:process.env.GITHUB_TOKEN}} : {})); }
function repository(packageName, platform) {
  need(['desktop-app', 'host-app'].includes(packageName) && ['mac', 'win'].includes(platform), 'package-platform');
  return `Aglit-AI/${packageName}-release`;
}
function releaseTag(packageName,version) {
  need(['desktop-app','host-app'].includes(packageName) && /^\d+\.\d+\.\d+$/.test(version),'package-version');
  return `v${version}`;
}
function windowsSigningPolicy(packageName,platform,value='signed') {
  need(['signed','unsigned-user-accepted'].includes(value) &&
    (value === 'signed' || platform === 'win'), 'windows-signing-policy');
  return value;
}
function sourceAdmission(packageName, version, source) {
  need(/^\d+\.\d+\.\d+$/.test(version) && /^[a-f0-9]{40}$/.test(source), 'source-version');
  need(!command('git',['status','--porcelain','--untracked-files=normal']).trim(), 'clean-release-tooling-required');
  const comparison = api(`repos/${SOURCE_REPO}/compare/${source}...master`,true);
  need(['ahead', 'identical'].includes(comparison.status), 'reviewed-master-source-required');
  const tooling = command('git',['rev-parse','HEAD']).trim();
  if (tooling !== source) {
    const policy = api(`repos/${SOURCE_REPO}/compare/${tooling}...master`,true);
    need(['ahead','identical'].includes(policy.status), 'reviewed-master-tooling-required');
  }
  const file = api(`repos/${SOURCE_REPO}/contents/packages/${packageName}/package.json?ref=${source}`,true);
  const manifest = JSON.parse(Buffer.from(file.content, 'base64').toString());
  need(manifest.name === '@aglit-ai/' + packageName && manifest.version === version, 'source-package-version');
}
function publicRepository(repo) {
  need(api(`repos/${repo}`).private === false, 'public-release-repository-required');
}
function inspect(directory, packageName, platform, version, source, policy='signed') {
  const unsigned = windowsSigningPolicy(packageName,platform,policy) === 'unsigned-user-accepted';
  // The inspector and its native subprocesses receive no GitHub/signing tokens.
  const env = Object.fromEntries(['PATH', 'SystemRoot', 'ProgramFiles', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL'].filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]));
  const python = process.platform === 'win32' ? 'python' : 'python3';
  let output;
  try {
    output = command(python, [path.join(__dirname, 'scan-github-release.py'), directory, packageName, platform, version, source, ...(unsigned?['--allow-unsigned-windows']:[])], { env, timeout: 1800000 });
  } catch (error) {
    // Only the local inspector owns these categories. Never echo a category
    // parsed from GitHub, native tool, or other remote subprocess diagnostics.
    const category = /^GitHub release rejected: ([a-z-]{1,64})\s*$/.exec(error?.stderr?.toString() ?? '')?.[1];
    throw Error(category ?? 'inspection-incomplete');
  }
  const receipt = parseReceipt(JSON.parse(output));
  need((receipt.windowsSigningPolicy === 'unsigned-user-accepted') === unsigned, 'windows-signing-policy');
  need(receipt.kind === 'aglit-github-release-v1' && receipt.package === packageName && receipt.platform === platform && receipt.sourceCommit === source && receipt.version === version && JSON.stringify(receipt.assets.map(a => a.name)) === JSON.stringify(assetNames(version, platform, packageName)), 'closed-inspection-receipt');
  return receipt;
}
function immutableFile(file) {
  const st = fs.lstatSync(file);
  need(st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.size > 0 && st.size <= 2 * 1024**3, 'regular-release-asset');
  return st;
}
async function digest(file) {
  const before = immutableFile(file), hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  const after = immutableFile(file);
  need(['dev','ino','size','mtimeMs','ctimeMs'].every(k => before[k] === after[k]), 'release-asset-changed');
  return hash.digest('hex');
}
async function assertAssets(directory, receipt) {
  for (const asset of receipt.assets) need(await digest(path.join(directory, asset.name)) === asset.sha256, 'release-asset-changed');
}
function parse(argv) {
  const packageName = argv.shift(), options = {};
  need(['desktop-app','host-app'].includes(packageName), 'package');
  while (argv.length) {
    const key = argv.shift();
    need(['--platform','--release-dir','--source','--version','--candidate','--mode','--windows-signing-policy'].includes(key) && !Object.hasOwn(options,key), 'option');
    const value = argv.shift();need(value && !value.startsWith('--'), 'option-value');options[key] = value;
  }
  const platform = options['--platform'];repository(packageName,platform);
  windowsSigningPolicy(packageName,platform,options['--windows-signing-policy']);
  return {packageName, platform, options};
}
async function stage(packageName, platform, options) {
  const policy = windowsSigningPolicy(packageName,platform,options['--windows-signing-policy']);
  const source = options['--source'] ?? command('git',['rev-parse','HEAD']).trim();
  need(!command('git',['status','--porcelain','--untracked-files=no']).trim(), 'clean-source-required');
  const manifest = JSON.parse(command('git',['show',`${source}:packages/${packageName}/package.json`]));
  const version = options['--version'] ?? manifest.version;
  sourceAdmission(packageName,version,source);
  const repo = repository(packageName,platform);publicRepository(repo);
  const directory = options['--release-dir'] ?? require('./build-github-package.cjs').build(packageName,platform,policy);
  need(typeof directory === 'string' && path.isAbsolute(directory) && fs.realpathSync(directory) === directory, 'absolute-release-directory-required');
  const workspace = path.join(root,'release','github-build-'+crypto.randomUUID());fs.mkdirSync(workspace,{recursive:true,mode:0o700});
  const stageRoot = path.join(workspace,'artifacts');fs.mkdirSync(stageRoot,{mode:0o700});
  const timing = require('./release-timings.cjs');
  const buildTiming = path.join(path.dirname(directory),'timings.jsonl');
  const buildRelative = path.relative(root,buildTiming);
  const timingFile = buildRelative.startsWith('release'+path.sep+'github-build-') && fs.existsSync(buildTiming) ? buildTiming : path.join(workspace,'timings.jsonl');
  process.env.AGLIT_GITHUB_RELEASE_TIMINGS=timingFile;
  const names = assetNames(version,platform,packageName);
  for (const name of names) {
    const inputName = name;
    const input = path.join(directory,inputName);immutableFile(input);
    fs.copyFileSync(input,path.join(stageRoot,name),fs.constants.COPYFILE_EXCL);
  }
  const receipt = timing.measureSync('privacy',()=>inspect(stageRoot,packageName,platform,version,source,policy));
  const updateName = platform === 'mac' ? 'latest-mac.yml' : 'latest.yml';
  fs.writeFileSync(path.join(stageRoot,updateName),updater(receipt),{flag:'wx',mode:0o400});
  fs.writeFileSync(path.join(stageRoot,`github-release-${platform}.json`),JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o400});
  await assertAssets(stageRoot,receipt);
  // Every byte is inspected before the first GitHub write, including draft assets.
  const candidate = `candidate-${packageName}-${platform}-${crypto.randomUUID()}`;
  gh(['release','create',candidate,'--repo',repo,'--draft','--title',`${packageName} verified candidate${policy==='unsigned-user-accepted'?' (unsigned Windows)':''}`,'--notes','Installer candidate awaiting the independent release workflow.']);
  for (const name of releaseAssetNames(version,platform,packageName)) {
    await assertAssets(stageRoot,receipt);
    timing.measureSync('upload',()=>gh(['release','upload',candidate,path.join(stageRoot,name),'--repo',repo],{timeout:1800000}));
  }
  gh(['workflow','run','package-github-release.yml','--repo',SOURCE_REPO,'--ref','master','-f',`package=${packageName}`,'-f',`platform=${platform}`,'-f',`candidate=${candidate}`,'-f',`source=${source}`,'-f',`version=${version}`,'-f',`windows_signing_policy=${policy}`]);
  const timings=timing.summarize(timingFile);fs.writeFileSync(path.join(workspace,'timing-summary.json'),JSON.stringify({package:packageName,platform,sourceCommit:source,timings},null,2)+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify({package:packageName,platform,version,candidate,repository:repo,workflowDispatched:true,published:false,timings}));
}
async function promote(packageName, platform, options) {
  const policy = windowsSigningPolicy(packageName,platform,options['--windows-signing-policy']);
  const source = options['--source'], version = options['--version'], candidate = options['--candidate'];
  need(new RegExp(`^candidate-${packageName}-${platform}-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$`).test(candidate??''), 'candidate-tag');
  sourceAdmission(packageName,version,source);
  const repo = repository(packageName,platform);publicRepository(repo);
  const release = JSON.parse(gh(['release','view',candidate,'--repo',repo,'--json','databaseId,isDraft,assets']));
  const updateName = platform === 'mac' ? 'latest-mac.yml' : 'latest.yml';
  const names = releaseAssetNames(version,platform,packageName);
  need(release.isDraft === true && JSON.stringify(release.assets.map(a=>a.name).sort()) === JSON.stringify([...names].sort()), 'candidate-inventory');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(),'aglit-github-release-'));
  try {
    for (const name of names) gh(['release','download',candidate,'--repo',repo,'--pattern',name,'--dir',temporary],{timeout:1800000});
    need(immutableFile(path.join(temporary,`github-release-${platform}.json`)).size <= 65536 && immutableFile(path.join(temporary,updateName)).size <= 16384, 'bounded-release-metadata');
    const receipt = inspect(temporary,packageName,platform,version,source,policy);
    need(fs.readFileSync(path.join(temporary,`github-release-${platform}.json`),'utf8') === JSON.stringify(receipt)+'\n', 'candidate-receipt');
    need(fs.readFileSync(path.join(temporary,updateName),'utf8') === updater(receipt), 'updater-integrity');
    await assertAssets(temporary,receipt);
    // Refuse changed/replaced remote assets and never clobber an existing version.
    const current = JSON.parse(gh(['release','view',candidate,'--repo',repo,'--json','databaseId,isDraft,assets']));
    need(JSON.stringify(current) === JSON.stringify(release), 'candidate-changed');
    const existing = spawnSync('gh',['api','--include',`repos/${repo}/releases/tags/${releaseTag(packageName,version)}`],{encoding:'utf8',stdio:'pipe',timeout:30000});
    const absent = !existing.error && existing.status === 1 && /^HTTP\/\S+\s+404\b/m.test(existing.stdout);
    let previous;
    if (!absent) {
      need(!existing.error && existing.status === 0, 'existing-version-unverifiable');
      previous = JSON.parse(gh(['release','view',releaseTag(packageName,version),'--repo',repo,'--json','databaseId,isDraft,isPrerelease,assets']));
      const otherNames = releaseAssetNames(version,platform==='mac'?'win':'mac',packageName);
      need(!previous.isDraft && !previous.isPrerelease && JSON.stringify(previous.assets.map(a=>a.name).sort()) === JSON.stringify(otherNames.sort()), 'version-platform-already-exists-or-incomplete');
    }
    if (options['--mode'] === 'verify') { console.log('Verified installer, ZIP, privacy, source and updater.');return; }
    need(options['--mode'] === 'publish','mode');
    const unsignedLabel = policy === 'unsigned-user-accepted' ? ' (unsigned Windows)' : '';
    if (previous) {
      // Package-wide workflow concurrency serializes the two OS publishers.
      // Upload the receipt last; readers cannot select an incomplete platform.
      const unchanged = JSON.parse(gh(['release','view',releaseTag(packageName,version),'--repo',repo,'--json','databaseId,isDraft,isPrerelease,assets']));
      need(JSON.stringify(unchanged) === JSON.stringify(previous), 'existing-version-changed');
      for (const name of names) {
        await assertAssets(temporary,receipt);
        gh(['release','upload',releaseTag(packageName,version),path.join(temporary,name),'--repo',repo],{timeout:1800000});
      }
    } else {
      gh(['release','edit',candidate,'--repo',repo,'--tag',releaseTag(packageName,version),'--title',`${packageName} v${version}${unsignedLabel}`,'--notes',`${packageName} installers and updater assets. Platform receipts record source and signing policy.`,'--draft=false','--latest=true']);
    }
    const published = JSON.parse(gh(['release','view',releaseTag(packageName,version),'--repo',repo,'--json','isDraft,assets,url']));
    const expected = [...names,...(previous ? previous.assets.map(a=>a.name) : [])];
    need(published.isDraft === false && JSON.stringify(published.assets.map(a=>a.name).sort()) === JSON.stringify(expected.sort()),'publication-unverified');
    console.log(JSON.stringify({published:true,url:published.url,package:packageName,platform,version}));
  } finally { fs.rmSync(temporary,{recursive:true,force:true}); }
}
async function main(argv) {
  const {packageName,platform,options} = parse(argv);
  const mode = options['--mode'] ?? 'stage';
  if (mode === 'stage') await stage(packageName,platform,options);
  else if (['verify','publish'].includes(mode)) await promote(packageName,platform,options);
  else throw Error('mode');
}
if(require.main===module) main(process.argv.slice(2)).catch(error=>{const category=/^[a-z-]{1,64}$/.test(error?.message??'')?error.message:null;if(category)console.error('Release check: '+category);console.error('GitHub package release stopped. No unchecked assets may be uploaded or promoted; preserve the candidate and inspect the private build result.');process.exitCode=1;});
module.exports={repository,releaseTag,assetNames,updater,parse,inspect};
