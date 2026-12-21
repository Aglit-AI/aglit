'use strict';
const fs = require('node:fs'), path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const custody = require('./customer-controller-windows-custody.cjs');
const pe = require('../../packages/desktop-app/scripts/utils/pe-authenticode.cjs');
const transport = require('../../packages/host-setup-shared/src/contracts/customer-windows-host-transport.json').node;

const repo = path.resolve(__dirname, '../..');
const manifestName = 'desktop-openvmm-manifest.json';
// The Desktop installer renders this same reviewed template as the Store Host.
const answerTemplate = 'customer-windows-unattended.xml';
const answerTemplateSha256 = 'bdef4f93602f321f73d8b956663ce124d6f2cd19b20cc524f01569d654a187aa';
const max = 128 * 1024 ** 2;
const signatureAllowance = 1024 * 1024;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const git = args => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, timeout: 15000 }).trim();
function frozen(source) {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !/^[a-f0-9]{40}$/.test(source) ||
      git(['rev-parse', 'HEAD']) !== source || git(['status', '--porcelain', '--untracked-files=no']))
    throw Error('Frozen Windows x64 Desktop source required');
}
function pin(file, bytes) {
  const sign = pe.isPeFile(file) && pe.signatureSize(bytes) === 0;
  return { bytes: bytes.length, sha256: sign ? pe.unsignedImageSha256(bytes) : hash(bytes),
    ...(sign ? { authenticode: true } : {}) };
}
function verify(pin, bytes, signed) {
  if (pin.authenticode === true) {
    if (pe.unsignedImageSha256(bytes) !== pin.sha256 ||
        (signed ? (bytes.length < pin.bytes || bytes.length > pin.bytes + signatureAllowance || !pe.signatureSize(bytes))
          : (bytes.length !== pin.bytes || pe.signatureSize(bytes) !== 0)))
      throw Error('Original Windows VM PE resource required');
  } else if (bytes.length !== pin.bytes || hash(bytes) !== pin.sha256) throw Error('Original Windows VM resource required');
}

async function build({ source, output, selector, expected }) {
  frozen(source);
  const admission = await require('./package-cd-windows-native-input.cjs').admit({sourceRoot:repo,source,packageName:'host-app',toolPackage:'desktop-app',selector});
  if (admission.identity !== expected) throw Error('Original pinned OpenVMM input descriptor changed');
  // This only reuses the reviewed public Windows inputs. The Desktop build
  // keeps its own signing policy and assembles both first-party helpers again.
  const desktop = path.join(repo, 'packages/desktop-app');
  const descriptorFile = admission.environment.AGLIT_CUSTOMER_WINDOWS_OPENVMM_ASSETS;
  const descriptor = JSON.parse(custody.heldBytes(descriptorFile, 16384));
  const upstream = require(path.join(desktop, 'scripts/windows-openvmm-pins.cjs'));
  const inputPath = row => path.join(path.dirname(descriptorFile), row.path);
  await admission.verify();

  // The enrolled Host inputs stay immutable. Require the exact Desktop
  // engine next to their descriptor, independently of the Host executable.
  const engine = upstream.desktopEngine;
  const verifyEngine = () => {
    const [proof] = custody.admitWindowsArtifactFiles([inputPath(engine)]);
    if (proof.bytes !== engine.bytes || proof.sha256 !== engine.sha256)
      throw Error('Pinned Desktop OpenVMM engine required');
  };
  verifyEngine();
  const sources = Object.fromEntries(Object.keys(upstream.files).map(name =>
    [name, inputPath(name === 'engine' ? engine : descriptor.files[name])]));

  custody.createPrivateWindowsChild(path.dirname(output), output);
  const openVmmRoot = path.join(output, 'native');
  const { files } = require(path.join(desktop, 'scripts/build-windows-openvmm-assets.cjs')).buildWindowsOpenVmmAssets({
    root: repo, output: openVmmRoot, sourceCommit: source,
    sources,
    notices: inputPath(descriptor.files.notices),
  });
  const aclRoot = path.join(output, 'acl');
  custody.createPrivateWindowsChild(output, aclRoot);
  const acl = require(path.join(desktop, 'scripts/build-windows-profile-acl.cjs')).buildWindowsProfileAcl({
    root: repo, output: aclRoot, sourceCommit: source,
  });
  const cli = require('./prepare-mini-computer-cli.cjs').prepareHostCliBootstrap(repo,{desktop:true});
  const resources = [
    ...['windows-openvmm-assets.json', ...Object.values(files).map(row => row.path)]
      .map(to => ({ from: path.join(openVmmRoot, to), to })),
    { from: path.join(aclRoot, acl.path), to: acl.path },
    { from: admission.environment.AGLIT_CUSTOMER_WINDOWS_TRANSPORT_NODE, to: 'windows-host-transport/node.exe' },
    { from: path.join(desktop, 'resources', answerTemplate), to: answerTemplate },
    ...cli.resources,
  ];
  // Materialize one closed input tree beside the native receipts. Packaging
  // never resolves arbitrary paths from the operator's input description.
  const payload = path.join(output, 'resources');
  custody.createPrivateWindowsChild(output, payload);
  for (const name of ['windows-openvmm', 'windows-openvmm/openssh', 'windows-host-transport']) {
    const directory = path.join(payload, name);
    custody.createPrivateWindowsChild(path.dirname(directory), directory);
  }
  const pins = {};
  for (const { from, to } of resources) {
    const bytes = custody.heldBytes(from, max);
    if (to === 'windows-host-transport/node.exe' && (bytes.length !== transport.bytes || hash(bytes) !== transport.sha256))
      throw Error('Original Windows guest transport required');
    if (to === answerTemplate && hash(bytes) !== answerTemplateSha256)
      throw Error('Reviewed Windows guest setup template required');
    if (to === cli.resources[0].to && !cli.verifiedResource(to, bytes)) throw Error('Original Windows CLI bootstrap required');
    const dest = path.join(payload, to);
    fs.writeFileSync(dest, bytes, { flag: 'wx' });
    pins[to] = to === 'windows-host-transport/node.exe' ? {bytes:bytes.length,sha256:hash(bytes)} : pin(dest, bytes);
  }
  frozen(source);
  await admission.verify();
  verifyEngine();
  custody.writePrivateWindowsFile(path.join(output, manifestName), Buffer.from(JSON.stringify({
    kind: 'aglit-desktop-windows-vm-v1', sourceCommit: source, files: pins,
  }) + '\n'));
}

function admit(directory, source) {
  frozen(source);
  if (!path.isAbsolute(directory) || path.resolve(directory) !== directory)
    throw Error('Original Desktop VM native output required');
  custody.admitWindowsDirectory(directory, true);
  const file = path.join(directory, manifestName), bytes = custody.heldBytes(file, 16384);
  const value = JSON.parse(bytes);
  const resourceRoot = path.join(directory, 'resources');
  const descriptor = JSON.parse(custody.heldBytes(path.join(resourceRoot, 'windows-openvmm-assets.json'), 16384));
  const own = createRequire(path.join(repo, 'packages/desktop-app/package.json'));
  const validate = new (own('ajv/dist/2020').default)({strict:true}).compile(own('./schema/windows-openvmm-assets.schema.json'));
  const cli = require('../../packages/host-setup-shared/src/contracts/customer-cli-bootstrap.cjs');
  if (!value || Object.keys(value).sort().join(',') !== 'files,kind,sourceCommit' ||
      value.kind !== 'aglit-desktop-windows-vm-v1' || value.sourceCommit !== source ||
      !validate(descriptor) || descriptor.sourceCommit !== source ||
      !value.files || Array.isArray(value.files)) throw Error('Original Desktop VM manifest required');
  const names = ['windows-profile-acl.node','windows-openvmm-assets.json','windows-host-transport/node.exe',
    answerTemplate,cli.archiveName,cli.descriptorName,...Object.values(descriptor.files).map(row=>row.path)].sort();
  if (Object.keys(value.files).sort().join(',') !== names.join(',')) throw Error('Closed Desktop VM resources required');
  for (const name of names) {
    const pin = value.files[name];
    if (!pin || !Number.isSafeInteger(pin.bytes) || pin.bytes < 1 || pin.bytes > max ||
        !/^[a-f0-9]{64}$/.test(pin.sha256) ||
        Object.keys(pin).sort().join(',') !== (pin.authenticode===true?'authenticode,bytes,sha256':'bytes,sha256'))
      throw Error('Original Desktop VM resource identity required');
  }
  if (value.files[answerTemplate].sha256 !== answerTemplateSha256 || value.files[answerTemplate].authenticode)
    throw Error('Reviewed Windows guest setup template required');
  if (value.files['windows-host-transport/node.exe'].bytes !== transport.bytes ||
      value.files['windows-host-transport/node.exe'].sha256 !== transport.sha256)
    throw Error('Pinned Windows guest transport required');
  const verifyResources = (root, signed) => {
    for (const name of names) {
      const pin = value.files[name];
      // The native custody reader admits at most 128 MiB. Allow signature
      // growth only for a resource the Desktop packager signs.
      const maximum = signed && pin.authenticode ? Math.min(max, pin.bytes + signatureAllowance) : pin.bytes;
      verify(pin, custody.heldBytes(path.join(root, name), maximum), signed);
    }
  };
  const verifyInputs = () => {
    frozen(source);
    if (!custody.heldBytes(file, 16384).equals(bytes)) throw Error('Original Desktop VM manifest changed');
    verifyResources(resourceRoot, false);
  };
  verifyInputs();
  return {
    // The ASAR file walker starts at a directory, even for one file.
    manifest: { from: directory, to: ".", filter: [manifestName] },
    resources: names.map(to => ({ from:path.join(resourceRoot,to),to })),
    verifyInputs,
    verifyCopiedResources: verifyResources,
    verifyCopied(resources, signed) {
      const asar = createRequire(path.join(repo,'packages/desktop-app/package.json'))('@electron/asar');
      const packageFile = path.join(resources, 'app.asar');
      if (asar.statFile(packageFile, manifestName).unpacked || !asar.extractFile(packageFile,manifestName).equals(bytes))
        throw Error('Packed Desktop VM manifest differs');
      verifyResources(resources, signed);
    },
  };
}

if (require.main === module) {
  const [source, output, selector, expected] = process.argv.slice(2);
  if (process.argv.length !== 6 || !path.isAbsolute(output) || !path.isAbsolute(selector) || !/^[a-f0-9]{64}$/.test(expected))
    throw Error('Source, original build output and native Windows input required');
  build({source,output,selector,expected}).catch(error=>{ console.error(error.message); process.exitCode=1; });
}
module.exports = { admit };
