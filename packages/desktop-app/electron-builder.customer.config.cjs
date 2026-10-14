"use strict";

// Customer packaging retains the complete production builder and its signing hooks.
// The entry resource is produced from the reviewed mounted composition separately;
// this configuration never manufactures readiness assertions or runtime authority.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createPublicKey } = require("node:crypto");
const { validate } = require("../../scripts/deploy/package-customer-mac.cjs");
const schema = require("../../scripts/deploy/customer-host-entry.schema.json");

const repoRoot = path.resolve(__dirname, "../..");
const forbidden = [
  "SKIP_CODE_SIGNING",
  "APPLE_SKIP_NOTARIZE",
  "AGLIT_MANAGED_PLAIN_FILES",
  "AGLIT_DESKTOP_DIST_SOURCE",
];
if (
  forbidden.some((name) => (process.env[name] || "").trim()) ||
  (process.env.CSC_IDENTITY_AUTO_DISCOVERY || "").trim().toLowerCase() ===
    "false" ||
  ["AGLIT_BUNDLE_RUNTIME_TOOLS", "AGLIT_BUNDLE_RUNTIME_PYTHON"].some(
    (name) => (process.env[name] || "").trim() === "0",
  )
) {
  throw new Error(
    "Customer packaging requires signing, ASAR and the full production runtime",
  );
}
if (process.env.NODE_ENV !== "production") {
  throw new Error("Customer packaging requires NODE_ENV=production");
}
const entryPath = process.env.AGLIT_CUSTOMER_ENTRY_MANIFEST;
const outputPath = process.env.AGLIT_CUSTOMER_OUTPUT_DIR;
const exclusionsPath = process.env.AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS;
if (
  !entryPath ||
  !path.isAbsolute(entryPath) ||
  !outputPath ||
  !path.isAbsolute(outputPath) || !exclusionsPath || !path.isAbsolute(exclusionsPath)
) {
  throw new Error(
    "Absolute reviewed customer entry manifest and isolated output directory required",
  );
}
if (
  fs.lstatSync(entryPath).isSymbolicLink() ||
  !fs.statSync(entryPath).isFile()
) {
  throw new Error("Customer entry manifest must be a regular file");
}
const entry = validate(schema, JSON.parse(fs.readFileSync(entryPath, "utf8")));
const exclusionsStat = fs.lstatSync(exclusionsPath);
const exclusions = JSON.parse(fs.readFileSync(exclusionsPath, "utf8"));
if (!exclusionsStat.isFile() || exclusionsStat.isSymbolicLink() || exclusionsStat.size > 256 * 1024 ||
    !exclusions || Object.keys(exclusions).sort().join(',') !== 'kind,publicKeys' ||
    exclusions.kind !== 'aglit-fleet-public-key-exclusions-v1' || !Array.isArray(exclusions.publicKeys) ||
    exclusions.publicKeys.length < 1 || exclusions.publicKeys.length > 100 ||
    new Set(exclusions.publicKeys).size !== exclusions.publicKeys.length) {
  throw new Error('Reviewed public fleet-key exclusion inventory required');
}
for (const key of exclusions.publicKeys) {
  if (typeof key !== 'string' || !key.startsWith('-----BEGIN PUBLIC KEY-----') ||
      key.length > 16384 || createPublicKey(key).asymmetricKeyType !== 'rsa')
    throw new Error('Only public RSA keys may be included in the exclusion inventory');
}
const git = (args) =>
  execFileSync("git", ["-C", repoRoot, ...args], { encoding: "utf8" }).trim();
if (
  git(["rev-parse", "HEAD"]) !== entry.sourceCommit ||
  git(["status", "--porcelain", "--untracked-files=no"])
) {
  throw new Error("Customer entry requires clean frozen release source");
}
if (entry.version !== require("./package.json").version) {
  throw new Error("Customer entry version must match the production app");
}
const output = path.resolve(outputPath);
const relativeOutput = path.relative(repoRoot, output);
if (
  !relativeOutput ||
  relativeOutput.startsWith("..") ||
  path.isAbsolute(relativeOutput) ||
  !relativeOutput.startsWith(`release${path.sep}customer-`) ||
  fs.existsSync(output)
) {
  throw new Error(
    "Customer output must be a new release/customer-* directory in this checkout",
  );
}

const base = require("./electron-builder.config.cjs");
const { admitCustomerMacFactoryBundle } = require('../../scripts/deploy/customer-mac-factory-bundle.cjs');
const factoryParsers = require('./dist-electron/desktop-app/electron/customer-mac-factory-package-admission.js');
const factoryBundle = admitCustomerMacFactoryBundle(
  process.env.AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST, entry.sourceCommit, factoryParsers,
);
if ((base.extraResources || []).some(resource => typeof resource === 'object' &&
    factoryBundle.resources.some(row => row.to === resource.to))) {
  throw new Error('Duplicate customer Mac factory package resource');
}
const nativeDirectory = path.join(__dirname, '.build', 'customer-restore');
fs.mkdirSync(nativeDirectory, { recursive: true });
const restoreHelper = path.join(nativeDirectory, 'customer-restore-image');
execFileSync('/usr/bin/xcrun', ['swiftc', '-O', '-target', 'arm64-apple-macos13.0',
  '-module-cache-path', path.join(nativeDirectory, 'module-cache'), '-framework', 'Virtualization',
  path.join(__dirname, 'electron/customer-restore-image.swift'), '-o', restoreHelper],
  { stdio: 'inherit', timeout: 120000 });
if (base.appId !== "ai.aglit.desktop" || base.productName !== "Aglit AI") {
  throw new Error("Customer packaging must retain the shared application identity");
}
if (
  !base.beforePack ||
  !base.afterPack ||
  !base.afterSign ||
  base.asar === false
) {
  throw new Error("Full production packaging/signing hooks and ASAR required");
}
if (
  (base.extraResources || []).some(
    (resource) =>
      typeof resource === "object" &&
      resource.to === "customer-host-entry.json",
  )
) {
  throw new Error("Duplicate customer entry resource");
}
if (base.mac && base.mac.sign) throw new Error('Review existing custom Mac signer before adding restore-helper signing');
module.exports = {
  ...base,
  mac: { ...base.mac, sign: async (options) => {
    if (!options || typeof options.app !== 'string' || !path.isAbsolute(options.app)) {
      throw new Error('Complete customer Mac signing options required');
    }
    const resources = path.join(fs.realpathSync(options.app), 'Contents/Resources');
    const ignore = factoryBundle.signingIgnore(resources, options.ignore);
    factoryBundle.verifyCopied(resources);
    await require('./scripts/sign-customer-restore-helper.cjs')({ ...options, ignore });
    factoryBundle.verifyCopied(resources);
  } },
  // One application identity and runtime for personal and managed installations.
  // The signed entry enables a fresh personal profile; managed launcher configuration
  // selects its existing profile without granting identity from the bundle itself.
  forceCodeSigning: true,
  asar: true,
  beforePack: async (context) => {
    factoryBundle.assertSource();
    const hook = typeof base.beforePack === 'function'
      ? base.beforePack : require(path.resolve(__dirname, base.beforePack));
    await hook(context);
    if (git(["rev-parse", "HEAD"]) !== entry.sourceCommit ||
        git(["status", "--porcelain", "--untracked-files=no"])) {
      throw new Error("Packaging changed the frozen customer release source");
    }
  },
  afterPack: async (context) => {
    const hook = typeof base.afterPack === 'function'
      ? base.afterPack : require(path.resolve(__dirname, base.afterPack));
    await hook(context);
    factoryBundle.verifyCopied(path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents/Resources'));
  },
  directories: { ...base.directories, output },
  extraResources: [
    ...(base.extraResources || []),
    ...factoryBundle.resources,
    { from: entryPath, to: "customer-host-entry.json" },
    { from: restoreHelper, to: "customer-restore-image" },
    { from: path.join(__dirname, 'resources/PrivacyInfo.xcprivacy'), to: "PrivacyInfo.xcprivacy" },
    { from: exclusionsPath, to: "customer-fleet-public-keys.json" },
  ],
};
