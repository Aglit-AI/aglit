#!/usr/bin/env node
"use strict";
// Package a reviewed customer .app. This command never installs, launches or publishes it.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { measureSync } = require('./release-timings.cjs');
const { spawnSync } = require("node:child_process");
const entrySchema = require("./customer-host-entry.schema.json");
const manifestSchema = require("./customer-installer-manifest.schema.json");
const controllerEntrySchema = require("./customer-controller-entry.schema.json");

function validate(schema, value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid customer manifest");
  const names = Object.keys(value);
  if (
    names.some((name) => !Object.hasOwn(schema.properties, name)) ||
    schema.required.some((name) => !Object.hasOwn(value, name))
  )
    throw new Error("Unknown or missing customer manifest field");
  for (const [name, rule] of Object.entries(schema.properties)) {
    const actual = value[name];
    if (Object.hasOwn(rule, "const") && actual !== rule.const)
      throw new Error("Customer manifest mismatch: " + name);
    if (
      rule.type === "string" &&
      (typeof actual !== "string" ||
        (rule.pattern && !new RegExp(rule.pattern).test(actual)))
    )
      throw new Error("Invalid customer manifest field: " + name);
    if (
      rule.type === "integer" &&
      (!Number.isSafeInteger(actual) || actual < rule.minimum)
    )
      throw new Error("Invalid customer manifest field: " + name);
  }
  return value;
}

function command(program, args, timeout = 120000) {
  const started = Date.now();
  const stage = program === 'codesign' && args.includes('--sign') ? 'dmg-sign' : program === 'xcrun' && args[0] === 'notarytool' && args[1] === 'submit' ? 'dmg-notarize' : program === 'hdiutil' && args[0] === 'create' ? 'dmg-create' : program === 'ditto' && args.includes('-c') ? 'zip-create' : null;
  const invoke = () => {
    const result=spawnSync(program,args,{encoding:'utf8',timeout,maxBuffer:1024*1024});
    if(result.error||result.status!==0)throw new Error(program+' failed ('+JSON.stringify({status:result.status,signal:result.signal,code:['ENOENT','EACCES','ETIMEDOUT','ENOBUFS'].includes(result.error?.code)?result.error.code:result.error?'subprocess-error':null,elapsedMs:Date.now()-started})+')');
    return result;
  };
  const result = stage ? measureSync(stage,invoke) : invoke();
  return result.stdout.trim();
}

async function digest(file, algorithm) {
  const hash = crypto.createHash(algorithm);
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest(algorithm === "sha512" ? "base64" : "hex");
}

function validateNotaryOptions(options) {
  if (Object.hasOwn(options, "notary-environment"))
    throw new Error("Password-based notarization is unsupported; use --notary-profile");
  if (!options["verify-only"] &&
      (typeof options["notary-profile"] !== "string" ||
       !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(options["notary-profile"])))
    throw new Error("A valid --notary-profile is required");
}

async function packageCustomerMac(options) {
  const allowed = [
    "app",
    "output",
    "version",
    "source",
    "identity",
    "notary-profile",
    "notary-environment",
    "verify-only",
  ];
  if (Object.keys(options).some((name) => !allowed.includes(name)))
    throw new Error("Unknown packaging option");
  validateNotaryOptions(options);
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("Mac Apple silicon packaging required");
  for (const name of ["app", "version", "source"])
    if (typeof options[name] !== "string" || !options[name])
      throw new Error("Required option: --" + name);
  const app = fs.realpathSync(options.app);
  const repoRoot = path.resolve(__dirname, "../..");
  if (
    command("git", ["-C", repoRoot, "rev-parse", "HEAD"]) !== options.source ||
    command("git", [
      "-C",
      repoRoot,
      "status",
      "--porcelain",
      "--untracked-files=no",
    ])
  )
    throw new Error("Clean frozen release source required");
  if (!app.endsWith(".app") || !fs.statSync(app).isDirectory())
    throw new Error("A customer .app bundle is required");
  const entryPath = path.join(
    app,
    "Contents/Resources/customer-host-entry.json",
  );
  const entryValue = JSON.parse(fs.readFileSync(entryPath, "utf8"));
  const managed = Object.hasOwn(entryValue ?? {}, 'buildFlavor');
  const vendor = entryValue?.kind === 'aglit-customer-controller-entry-v2';
  const entry = validate(managed ? require('./managed-controller-entry.schema.json') : vendor ? require('./customer-controller-entry-v2.schema.json') : entryValue?.kind === 'aglit-customer-controller-entry-v1' ? controllerEntrySchema : entrySchema, entryValue);
  if (
    entry.sourceCommit !== options.source ||
    entry.version !== options.version
  )
    throw new Error("Frozen source/version do not match the customer app");
  const { admitCustomerMacFactoryBundle, hasHardenedCodeDirectory,
    customerMacPublisherRequirement } = require('./customer-mac-factory-bundle.cjs');
  const thin = vendor || entry.kind === 'aglit-customer-controller-entry-v1';
  const controller = thin ? require('./customer-controller-package.cjs').admit(
    process.env.AGLIT_CUSTOMER_CONTROLLER_BUILD, entry.sourceCommit, repoRoot) : undefined;
  const controllerRequire = controller ? require('node:module').createRequire(
    path.join(repoRoot, 'packages/host-app/package.json')) : undefined;
  if (controller) require('./customer-controller-package.cjs').verifyAsar(
    path.join(app, 'Contents/Resources/app.asar'), controller, controllerRequire('@electron/asar'));
  const factoryParsers = require(controller ? path.join(controller.app, 'controller/factory-admission.cjs') : path.join(repoRoot,
    'packages/desktop-app/dist-electron/desktop-app/electron/customer-mac-factory-package-admission.js'));
  if(vendor?Object.hasOwn(process.env,'AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST')||Object.hasOwn(process.env,'AGLIT_CUSTOMER_SETUP_SOURCE')&&process.env.AGLIT_CUSTOMER_SETUP_SOURCE!=='official-vendor-image':Object.hasOwn(process.env,'AGLIT_CUSTOMER_SETUP_SOURCE')||Object.hasOwn(process.env,'AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST'))throw Error('Exact packaged customer setup mode required');
  const factoryBundle = managed || vendor ? null : admitCustomerMacFactoryBundle(
    process.env.AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST, entry.sourceCommit, factoryParsers,
  );
  const vendorBootstrap = vendor ? require('./customer-mac-vendor-bootstrap.cjs').admitCustomerMacVendorBootstrap(process.env.AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST) : null;
  if(vendorBootstrap)process.once('exit',()=>vendorBootstrap.close());
  const resources = path.join(app, 'Contents/Resources');
  const archiveInput = Object.hasOwn(process.env, 'AGLIT_CUSTOMER_MAC_GUEST_ARCHIVE');
  const { admitCustomerMacBundledGuest, assertHostTreeBudget, hasBundledGuest, resource: archiveResource } = require('./customer-mac-bundled-guest.cjs');
  if(managed){
    if(archiveInput||hasBundledGuest(resources))throw Error('Managed existing-VM artifact cannot select a guest archive');
    for(const leaf of ['customer-mac-factory.json','customer-tart-channel','customer-mac-vnc-client','customer-guest-desktop-observer','customer-tart-lifetime','customer-restore-image','customer-vendor-bootstrap','customer-vendor-bootstrap.json','customer-guest-baseline.json','customer-fleet-public-keys.json','customer-guest-release-trust.json',archiveResource])if(fs.existsSync(path.join(resources,leaf)))throw Error('Managed existing-VM artifact contains fresh setup resources');
  }else {
    factoryBundle?.verifyCopied(resources);vendorBootstrap?.verifyCopied(resources);
    if(vendor&&fs.existsSync(path.join(resources,'customer-mac-factory.json'))||!vendor&&['customer-vendor-bootstrap','customer-vendor-bootstrap.json'].some(leaf=>fs.existsSync(path.join(resources,leaf))))throw Error('Customer setup modes cannot mix resources');
  }
  const plist = path.join(app, "Contents/Info.plist");
  const bundleId = command("/usr/libexec/PlistBuddy", [
    "-c",
    "Print :CFBundleIdentifier",
    plist,
  ]);
  const version = command("/usr/libexec/PlistBuddy", [
    "-c",
    "Print :CFBundleShortVersionString",
    plist,
  ]);
  if (bundleId !== "ai.aglit.desktop" || version !== entry.version)
    throw new Error("Customer bundle identity/version required");
  command("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--all-architectures",
    "-R", customerMacPublisherRequirement, app]);
  // codesign emits display metadata on stderr; inspect it separately without exposing keys.
  const display = spawnSync("codesign", ["--display", "--verbose=4", app], {
    encoding: "utf8",
    timeout: 15000,
  });
  if (
    display.status !== 0 ||
    !/Authority=Developer ID Application:/.test(display.stderr) ||
    !hasHardenedCodeDirectory(display.stderr)
  )
    throw new Error("Developer ID and hardened runtime required");
  command("/usr/sbin/spctl", ["--assess", "--type", "execute", "--verbose=2", app]);
  command("xcrun", ["stapler", "validate", app]);
  let guestArchive;
  try {
  const bundledFile = path.join(resources, archiveResource);
  if (!managed && (archiveInput || hasBundledGuest(resources))) {
    if (!thin || !hasBundledGuest(resources)) throw Error('Bundled guest archive requires the complete customer controller resource');
    const baseline = require(path.join(controller.app, 'controller/baseline-admission.cjs')).parseCustomerGuestBaseline(
      JSON.parse(require('./customer-controller-package.cjs').read(path.join(resources, 'customer-guest-baseline.json'), 16384)));
    guestArchive = admitCustomerMacBundledGuest(archiveInput ? process.env.AGLIT_CUSTOMER_MAC_GUEST_ARCHIVE : bundledFile, baseline);
    guestArchive.verifyCopied(bundledFile); assertHostTreeBudget(app);
  }
  if (options["verify-only"])
    return {
      verifiedApp: app,
      sourceCommit: entry.sourceCommit,
      version: entry.version,
      published: false,
    };
  for (const name of ["output", "identity"])
    if (typeof options[name] !== "string" || !options[name])
      throw new Error("Required option: --" + name);
  const notaryProfile = options["notary-profile"];
  const { credentialNameForProfile, withAppleNotaryCredentials, notaryToolArguments } =
    require('./apple-notary-credential.cjs');
  if (!options.identity.startsWith("Developer ID Application:"))
    throw new Error("Developer ID signing identity required");
  const output = path.resolve(options.output);
  if (fs.existsSync(output))
    throw new Error("Output must be a new versioned directory");
  // Resolve tooling before any staging/signing work. Use the pinned builder's
  // streaming implementation rather than the removed app-builder-bin CLI.
  const {
    buildBlockMap,
  } = (controllerRequire ? require('node:module').createRequire(
    controllerRequire.resolve('electron-builder/package.json')) : require)("app-builder-lib/out/targets/blockmap/blockmap");
  if (typeof buildBlockMap !== "function")
    throw new Error("Installed builder blockmap API unavailable");
  fs.mkdirSync(output, { recursive: true });
  const staging = fs.mkdtempSync(path.join(output, ".dmg-stage-"));
  const stem = (managed ? "Aglit.Managed-" : "Aglit.Customer-") + entry.version + "-mac-arm64";
  const dmg = path.join(output, stem + ".dmg");
  const zip = path.join(output, stem + ".zip");
  try {
    const stagedApp = path.join(staging, "Aglit AI.app");
    guestArchive?.verify();
    command("ditto", [app, stagedApp], 600000);
    if (guestArchive) { guestArchive.verifyCopied(path.join(stagedApp, 'Contents/Resources', archiveResource)); assertHostTreeBudget(stagedApp); }
    command("codesign", ["--verify", "--deep", "--strict", stagedApp]);
    command("/usr/sbin/spctl", ["--assess", "--type", "execute", stagedApp]);
    command("xcrun", ["stapler", "validate", stagedApp]);
    fs.symlinkSync("/Applications", path.join(staging, "Applications"));
    command(
      "hdiutil",
      [
        "create",
        "-volname",
        "Aglit AI",
        "-srcfolder",
        staging,
        "-format",
        "UDZO",
        dmg,
      ],
      600000,
    );
    const keychain = require('./macos-signing-keychain.cjs').prepareManagedMacSigningKeychain();
    command(
      "codesign",
      ["--sign", options.identity, ...(keychain ? ["--keychain", keychain] : []), "--timestamp", dmg],
      120000,
    );
    command("codesign", ["--verify", "--strict", dmg]);
    require('./macos-signing-keychain.cjs').prepareManagedMacSigningKeychain();
    withAppleNotaryCredentials(credentialNameForProfile(notaryProfile), () => ({ keychainProfile: notaryProfile }),
      credentials => command("xcrun", [
        "notarytool",
        "submit",
        dmg,
        ...notaryToolArguments(credentials),
        "--wait",
        "--timeout",
        "30m",
      ], 1900000));
    command("xcrun", ["stapler", "staple", dmg]);
    command("xcrun", ["stapler", "validate", dmg]);
    command("/usr/sbin/spctl", [
      "--assess",
      "--type",
      "open",
      "--context",
      "context:primary-signature",
      "--verbose=2",
      dmg,
    ]);
    command(
      "ditto",
      ["-c", "-k", "--sequesterRsrc", "--keepParent", stagedApp, zip],
      600000,
    );
    await buildBlockMap(zip, "gzip", zip + ".blockmap");
    const manifest = validate(managed ? require("./managed-host-installer-manifest.schema.json") : manifestSchema, {
      kind: managed ? "aglit-managed-host-installer" : "aglit-customer-installer",
      version: entry.version,
      platform: "mac",
      arch: "arm64",
      sourceCommit: entry.sourceCommit,
      fileName: path.basename(dmg),
      sha256: await digest(dmg, "sha256"),
      size: fs.statSync(dmg).size,
      signed: true,
      notarized: true,
    });
    fs.writeFileSync(
      path.join(output, "customer-installer.json"),
      JSON.stringify(manifest, null, 2) + "\n",
    );
    const sums = [];
    for (const file of [dmg, zip, zip + ".blockmap"])
      sums.push((await digest(file, "sha256")) + "  " + path.basename(file));
    const zipSha512 = await digest(zip, "sha512");
    fs.writeFileSync(
      path.join(output, "latest-mac.yml"),
      "version: " +
        entry.version +
        "\nfiles:\n  - url: " +
        path.basename(zip) +
        "\n    sha512: " +
        zipSha512 +
        "\n    size: " +
        fs.statSync(zip).size +
        "\npath: " +
        path.basename(zip) +
        "\nsha512: " +
        zipSha512 +
        "\nreleaseDate: " +
        new Date().toISOString() +
        "\n",
    );
    for (const name of ["customer-installer.json", "latest-mac.yml"])
      sums.push(
        (await digest(path.join(output, name), "sha256")) + "  " + name,
      );
    fs.writeFileSync(path.join(output, "SHA256SUMS"), sums.join("\n") + "\n");
    return {
      output,
      manifest,
      published: false,
      installed: false,
      requiresPackagedSecurityAndPhysicalSmoke: true,
    };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  } finally { guestArchive?.close(); vendorBootstrap?.close(); }
}

function parseOptions(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].replace(/^--/, "");
    if (!argv[i].startsWith("--") || Object.hasOwn(options, name))
      throw new Error("Invalid or duplicate option");
    if (name === "verify-only" || name === "notary-environment") options[name] = true;
    else {
      const value = argv[++i];
      if (!value || value.startsWith("--"))
        throw new Error("Missing option value");
      options[name] = value;
    }
  }
  validateNotaryOptions(options);
  return options;
}
if (require.main === module) {
  const options = parseOptions(process.argv.slice(2));
  if (
    !options["verify-only"] &&
    !process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID
  ) {
    const wrapped = spawnSync(
      process.execPath,
      [
        path.join(__dirname, "with-heavy-deploy-lease.js"),
        "--label",
        "desktop-customer-package",
        "--wait-ms",
        "60000",
        "--",
        process.execPath,
        __filename,
        ...process.argv.slice(2),
      ],
      { stdio: "inherit" },
    );
    process.exitCode = wrapped.status ?? 1;
  } else {
    packageCustomerMac(options)
      .then((value) => console.log(JSON.stringify(value, null, 2)))
      .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
      });
  }
}
module.exports = { validate, parseOptions, packageCustomerMac };
