#!/usr/bin/env node
"use strict";
// Package a reviewed customer .app. This command never installs, launches or publishes it.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const entrySchema = require("./customer-host-entry.schema.json");
const manifestSchema = require("./customer-installer-manifest.schema.json");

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
  const result = spawnSync(program, args, {
    encoding: "utf8",
    timeout,
    maxBuffer: 1024 * 1024,
  });
  if (result.error || result.status !== 0)
    throw new Error(
      program +
        " failed: " +
        (result.error?.message || result.stderr || result.stdout),
    );
  return result.stdout.trim();
}

async function digest(file, algorithm) {
  const hash = crypto.createHash(algorithm);
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest(algorithm === "sha512" ? "base64" : "hex");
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
  if (options["notary-environment"] !== undefined && options["notary-environment"] !== true)
    throw new Error("--notary-environment must be a switch");
  if (options["notary-profile"] && options["notary-environment"])
    throw new Error("Choose one notarization credential source");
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
  const entry = validate(
    entrySchema,
    JSON.parse(fs.readFileSync(entryPath, "utf8")),
  );
  if (
    entry.sourceCommit !== options.source ||
    entry.version !== options.version
  )
    throw new Error("Frozen source/version do not match the customer app");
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
  command("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app]);
  // codesign emits display metadata on stderr; inspect it separately without exposing keys.
  const display = spawnSync("codesign", ["--display", "--verbose=4", app], {
    encoding: "utf8",
    timeout: 15000,
  });
  if (
    display.status !== 0 ||
    !/Authority=Developer ID Application:/.test(display.stderr) ||
    !/flags=.*runtime/.test(display.stderr)
  )
    throw new Error("Developer ID and hardened runtime required");
  command("spctl", ["--assess", "--type", "execute", "--verbose=2", app]);
  command("xcrun", ["stapler", "validate", app]);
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
  let notaryCredentials;
  if (options["notary-environment"]) {
    // Reuse the signer's existing environment, without creating a keychain
    // credential profile or copying credentials into a release checkout.
    for (const name of ["APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"])
      if (!process.env[name]?.trim()) throw new Error("Missing notarization setting: " + name);
    notaryCredentials = ["--apple-id", process.env.APPLE_ID, "--password",
      process.env.APPLE_APP_SPECIFIC_PASSWORD, "--team-id", process.env.APPLE_TEAM_ID];
  } else {
    if (typeof options["notary-profile"] !== "string" || !options["notary-profile"])
      throw new Error("Required option: --notary-profile or --notary-environment");
    notaryCredentials = ["--keychain-profile", options["notary-profile"]];
  }
  if (!options.identity.startsWith("Developer ID Application:"))
    throw new Error("Developer ID signing identity required");
  const output = path.resolve(options.output);
  if (fs.existsSync(output))
    throw new Error("Output must be a new versioned directory");
  // Resolve tooling before any staging/signing work. Use the pinned builder's
  // streaming implementation rather than the removed app-builder-bin CLI.
  const {
    buildBlockMap,
  } = require("app-builder-lib/out/targets/blockmap/blockmap");
  if (typeof buildBlockMap !== "function")
    throw new Error("Installed builder blockmap API unavailable");
  fs.mkdirSync(output, { recursive: true });
  const staging = fs.mkdtempSync(path.join(output, ".dmg-stage-"));
  const stem = "Aglit.Customer-" + entry.version + "-mac-arm64";
  const dmg = path.join(output, stem + ".dmg");
  const zip = path.join(output, stem + ".zip");
  try {
    const stagedApp = path.join(staging, "Aglit AI.app");
    command("ditto", [app, stagedApp], 600000);
    command("codesign", ["--verify", "--deep", "--strict", stagedApp]);
    command("spctl", ["--assess", "--type", "execute", stagedApp]);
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
    command(
      "codesign",
      ["--sign", options.identity, "--timestamp", dmg],
      120000,
    );
    command("codesign", ["--verify", "--strict", dmg]);
    command(
      "xcrun",
      [
        "notarytool",
        "submit",
        dmg,
        ...notaryCredentials,
        "--wait",
        "--timeout",
        "30m",
      ],
      1900000,
    );
    command("xcrun", ["stapler", "staple", dmg]);
    command("xcrun", ["stapler", "validate", dmg]);
    command("spctl", [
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
    const manifest = validate(manifestSchema, {
      kind: "aglit-customer-installer",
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
