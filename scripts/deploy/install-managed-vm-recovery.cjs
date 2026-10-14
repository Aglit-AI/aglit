"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { readConfig } = require("./managed-vm-recovery.cjs");

// Provisioning input comes only from the existing host deployment adapter.
// Keys are the guest's existing device keys, never generated or exposed.
function install(input, options = {}) {
  const platform =
    options.platform ??
    (process.platform === "darwin"
      ? "mac"
      : process.platform === "win32"
        ? "win"
        : "");
  if (
    !["mac", "win"].includes(platform) ||
    !Array.isArray(input.guestTargets) ||
    !input.guestTargets.length
  )
    throw new Error("Managed guest targets required");
  const root = options.root ?? path.join(os.homedir(), ".aglit-vm-recovery");
  const run = options.run ?? execFileSync;
  const protectWindowsFile = (filename) => {
    if (platform !== "win" || options.configureOnly) return;
    if (path.dirname(filename) !== root || !fs.lstatSync(filename).isFile() || fs.lstatSync(filename).isSymbolicLink())
      throw new Error("Recovery ACL requires an owned regular file");
    const literal = (value) => "'" + String(value).replace(/'/g, "''") + "'";
    const command = "$ErrorActionPreference='Stop'; $account=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name; & icacls " +
      literal(filename) + " /inheritance:r /grant:r ($account+':F') 'SYSTEM:F' | Out-Null; if($LASTEXITCODE -ne 0){throw 'Recovery file ACL failed'}";
    run(input.hypervisor, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")], { stdio: "ignore" });
  };
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  fs.chmodSync(root, 0o700);
  if (platform === "win" && !options.configureOnly) {
    // Protect the directory before writing the shared enrolled key.
    const literal = (value) => "'" + String(value).replace(/'/g, "''") + "'";
    const command =
      "$ErrorActionPreference='Stop'; $account=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name; & icacls " +
      literal(root) +
      " /inheritance:r /grant:r ($account+':(OI)(CI)F') 'SYSTEM:(OI)(CI)F' | Out-Null; if($LASTEXITCODE -ne 0){throw 'Recovery ACL failed'}";
    run(
      input.hypervisor,
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(command, "utf16le").toString("base64"),
      ],
      { stdio: "ignore" },
    );
  }
  const configPath = path.join(root, "host-config.json");
  // Repair older installs whose recursive directory-only grants emptied file ACLs.
  if (fs.existsSync(configPath)) protectWindowsFile(configPath);
  const previous = fs.existsSync(configPath) ? readConfig(configPath) : null;
  if (
    previous &&
    (previous.api_origin !== input.apiOrigin ||
      previous.platform !== platform ||
      previous.hypervisor !== input.hypervisor)
  )
    throw new Error("Existing host recovery scope differs");
  const enrolled = input.guestTargets.map((target) => {
    if (
      !/^[A-Za-z0-9._:-]{1,128}$/.test(target.deviceId) ||
      !target.vmName ||
      typeof target.deviceIdentity?.privateKeyBase64 !== "string"
    )
      throw new Error("Enrolled VM identity required");
    const keyPath = path.join(root, target.deviceId + ".pem");
    const existingKey = Buffer.from(
      target.deviceIdentity.privateKeyBase64,
      "base64",
    );
    // Parse locally so malformed provisioning fails before scheduling.
    require("node:crypto").createPrivateKey(existingKey);
    return {
      device: {
        device_id: target.deviceId,
        vm_name: target.vmName,
        key_path: keyPath,
      },
      key: existingKey,
    };
  });
  const devices = [
    ...(previous?.devices ?? []).filter(
      (device) =>
        !enrolled.some((entry) => entry.device.device_id === device.device_id),
    ),
    ...enrolled.map((entry) => entry.device),
  ];
  const script = path.join(root, "managed-vm-recovery.cjs");
  if (fs.existsSync(script)) protectWindowsFile(script);
  fs.copyFileSync(path.join(__dirname, "managed-vm-recovery.cjs"), script);
  const temporaryConfig = configPath + ".tmp";
  fs.writeFileSync(
    temporaryConfig,
    JSON.stringify({
      api_origin: input.apiOrigin,
      platform,
      hypervisor: input.hypervisor,
      state_directory: path.join(root, "state"),
      devices,
    }),
    { mode: 0o600 },
  );
  readConfig(temporaryConfig);
  if (new Set(devices.map((device) => device.vm_name)).size !== devices.length)
    throw new Error("VM bindings must be unique");
  for (const entry of enrolled) {
    if (fs.existsSync(entry.device.key_path)) protectWindowsFile(entry.device.key_path);
    fs.writeFileSync(entry.device.key_path, entry.key, { mode: 0o600 });
    fs.chmodSync(entry.device.key_path, 0o600);
  }
  fs.renameSync(temporaryConfig, configPath);
  if (options.configureOnly) return { configPath, script };
  for (const filename of [configPath, script, ...enrolled.map((entry) => entry.device.key_path)])
    protectWindowsFile(filename);
  if (platform === "mac") {
    const escape = (value) =>
      String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    const label = "ai.aglit.vm-recovery";
    const agents = path.join(os.homedir(), "Library", "LaunchAgents");
    fs.mkdirSync(agents, { recursive: true });
    const plist = path.join(agents, label + ".plist");
    fs.writeFileSync(
      plist,
      '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>' +
        "<key>Label</key><string>" +
        label +
        "</string><key>ProgramArguments</key><array>" +
        [process.execPath, script, configPath]
          .map((value) => "<string>" + escape(value) + "</string>")
          .join("") +
        "</array><key>RunAtLoad</key><true/><key>StartInterval</key><integer>60</integer>" +
        "<key>StandardErrorPath</key><string>/dev/null</string></dict></plist>",
    );
    const domain = "gui/" + process.getuid();
    try {
      run("/bin/launchctl", ["bootout", domain + "/" + label], {
        stdio: "ignore",
      });
    } catch {}
    run("/bin/launchctl", ["bootstrap", domain, plist], { stdio: "ignore" });
  } else {
    // Paths are installer-owned, encoded as literal PowerShell strings.
    const literal = (value) => "'" + String(value).replace(/'/g, "''") + "'";
    const command =
      "$ErrorActionPreference='Stop'; $account=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name; " +
      "& icacls " +
      literal(root) +
      " /inheritance:r /grant:r ($account+':(OI)(CI)F') 'SYSTEM:(OI)(CI)F' | Out-Null; if($LASTEXITCODE -ne 0){throw 'Recovery ACL failed'}; " +
      "$action=New-ScheduledTaskAction -Execute " +
      literal(process.execPath) +
      " -Argument " +
      literal('"' + script + '" "' + configPath + '"') +
      "; " +
      "$trigger=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1); " +
      "$principal=New-ScheduledTaskPrincipal -UserId $account -LogonType S4U -RunLevel Highest; " +
      "$settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -StartWhenAvailable; " +
      "Register-ScheduledTask -TaskName 'Aglit VM Recovery' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null";
    run(
      input.hypervisor,
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(command, "utf16le").toString("base64"),
      ],
      { stdio: "ignore" },
    );
  }
  return { installed: true };
}
module.exports = { install };
if (require.main === module) {
  let data = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    data += chunk;
  });
  process.stdin.on("end", () => {
    try {
      install(JSON.parse(data));
      console.log("Restart-only host recovery installed.");
    } catch {
      console.error("Unable to provision host VM recovery.");
      process.exitCode = 1;
    }
  });
}
