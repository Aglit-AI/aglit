"use strict";
// Scheduled once per minute on the physical host. No listener, tunnel or agent runtime.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const os = require("node:os");

const ID = /^[A-Za-z0-9._:-]{1,128}$/;
// The hosted static-VM recovery endpoint has been retired. Existing host
// bindings and keys remain on disk for the operator to reconcile.
function retiredRecoveryOrigin(origin) {
  return new URL(origin).origin === "https://console.aglit.ai";
}
function readConfig(filename) {
  const config = JSON.parse(fs.readFileSync(filename, "utf8"));
  if (
    !config ||
    Object.keys(config).some(
      (key) =>
        ![
          "api_origin",
          "platform",
          "hypervisor",
          "state_directory",
          "devices",
        ].includes(key),
    ) ||
    !["mac", "win"].includes(config.platform) ||
    !path.isAbsolute(config.hypervisor) ||
    !path.isAbsolute(config.state_directory) ||
    !Array.isArray(config.devices) ||
    !config.devices.length
  )
    throw new Error("Invalid host recovery configuration");
  const origin = new URL(config.api_origin);
  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    throw new Error("Recovery requires a fixed HTTPS origin");
  const ids = new Set();
  for (const device of config.devices) {
    if (
      !device ||
      Object.keys(device).some(
        (key) => !["device_id", "vm_name", "key_path"].includes(key),
      ) ||
      !ID.test(device.device_id) ||
      ids.has(device.device_id) ||
      typeof device.vm_name !== "string" ||
      !device.vm_name.trim() ||
      device.vm_name.startsWith("-") ||
      /[\r\n\0/\\]/.test(device.vm_name) ||
      !path.isAbsolute(device.key_path)
    )
      throw new Error("Invalid enrolled VM binding");
    ids.add(device.device_id);
  }
  return config;
}
async function signedPost(config, device, operation, body, fetchImpl = fetch) {
  const requestPath = "/api/device-recovery/" + operation;
  const text = JSON.stringify(body);
  const digest = crypto.createHash("sha256").update(text).digest("hex");
  const timestamp = new Date().toISOString();
  const nonce = crypto.randomUUID();
  const canonical = [
    "method=POST",
    "path=" + requestPath,
    "timestamp=" + timestamp,
    "nonce=" + nonce,
    "deviceId=" + device.device_id,
    "bodySha256=" + digest,
  ].join("\n");
  const signature = crypto
    .sign("RSA-SHA256", Buffer.from(canonical), {
      key: fs.readFileSync(device.key_path),
      padding: crypto.constants.RSA_PKCS1_PADDING,
    })
    .toString("base64url");
  const response = await fetchImpl(new URL(requestPath, config.api_origin), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      "content-type": "application/json",
      "x-aglit-device-id": device.device_id,
      "x-aglit-request-timestamp": timestamp,
      "x-aglit-request-nonce": nonce,
      "x-aglit-signed-path": requestPath,
      "x-aglit-body-sha256": digest,
      "x-aglit-signature-version": "v1",
      "x-aglit-signature-algorithm": "RSA-SHA256",
      "x-aglit-request-signature": signature,
    },
    body: text,
  });
  if (!response.ok)
    throw new Error("Recovery request failed: HTTP " + response.status);
  return response.json();
}
function saveLedger(filename, record) {
  const temporary = filename + ".tmp";
  const fd = fs.openSync(temporary, "w", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(record));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temporary, filename);
  // Persist the rename before issuing a disruptive operation.
  if (process.platform !== "win32") {
    const directory = fs.openSync(path.dirname(filename), "r");
    try {
      fs.fsyncSync(directory);
    } finally {
      fs.closeSync(directory);
    }
  }
}
function restartVm(config, device) {
  if (config.platform === "mac") {
    const run = (args) =>
      execFileSync(config.hypervisor, args, {
        timeout: 90000,
        stdio: ["ignore", "pipe", "pipe"],
      });
    // Reuse the enrolled managed launcher, preserving Softnet, display and all
    // saved run flags. Never substitute a bare Tart run for that configuration.
    const domain = "gui/" + process.getuid();
    const service = domain + "/ai.aglit." + device.vm_name + "-vm";
    const plist = path.join(
      os.homedir(),
      "Library",
      "LaunchAgents",
      "ai.aglit." + device.vm_name + "-vm.plist",
    );
    fs.accessSync(plist, fs.constants.R_OK);
    const launch = (args) =>
      execFileSync("/bin/launchctl", args, {
        timeout: 30000,
        stdio: ["ignore", "pipe", "pipe"],
      });
    launch(["print", service]); // Verify ownership before any stop.
    launch(["bootout", service]);
    try {
      if (
        JSON.parse(run(["get", device.vm_name, "--format", "json"]).toString())
          .Running === true
      )
        run(["stop", device.vm_name]);
      if (
        JSON.parse(run(["get", device.vm_name, "--format", "json"]).toString())
          .Running === true
      )
        throw new Error("VM did not stop");
    } finally {
      launch(["bootstrap", domain, plist]);
    }
    return new Promise((resolve, reject) => {
      let attempts = 0;
      const check = () => {
        try {
          if (
            JSON.parse(
              run(["get", device.vm_name, "--format", "json"]).toString(),
            ).Running === true
          )
            return resolve();
        } catch {}
        if (++attempts >= 45) return reject(new Error("VM did not start"));
        setTimeout(check, 1000);
      };
      check();
    });
  }
  // Fixed PowerShell program, VM name passed as a literal environment value.
  const script =
    "$ErrorActionPreference='Stop'; $matches=@(Get-VM -ErrorAction Stop | Where-Object { $_.Name -ceq $env:AGLIT_RECOVERY_VM_NAME }); if($matches.Count -ne 1){throw 'Exact enrolled VM required'}; $vm=$matches[0]; if($vm.State -eq 'Off'){Start-VM -VM $vm -ErrorAction Stop | Out-Null}else{Stop-VM -VM $vm -TurnOff -Force -Confirm:$false -ErrorAction Stop; Start-VM -VM $vm -ErrorAction Stop | Out-Null}; if((Get-VM -Id $vm.Id).State -ne 'Running'){throw 'VM did not start'}";
  execFileSync(
    config.hypervisor,
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    {
      timeout: 120000,
      env: { ...process.env, AGLIT_RECOVERY_VM_NAME: device.vm_name },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}
async function pollDevice(config, device, dependencies = {}) {
  const post =
    dependencies.post ??
    ((operation, body) => signedPost(config, device, operation, body));
  const restart = dependencies.restart ?? (() => restartVm(config, device));
  const response = await post("poll", {});
  const request = response.restart;
  if (request === null) return;
  if (
    !request ||
    Object.keys(request).some(
      (key) =>
        ![
          "request_id",
          "device_id",
          "status",
          "expires_at",
          "poll_interval_seconds",
        ].includes(key),
    ) ||
    !ID.test(request.request_id) ||
    request.device_id !== device.device_id ||
    request.status !== "queued" ||
    request.poll_interval_seconds !== 60 ||
    !Number.isFinite(Date.parse(request.expires_at)) ||
    Date.parse(request.expires_at) <= Date.now() ||
    Date.parse(request.expires_at) > Date.now() + 5 * 60_000 + 5000
  )
    throw new Error("Invalid restart delivery");
  fs.mkdirSync(config.state_directory, { recursive: true, mode: 0o700 });
  const ledgerPath = path.join(
    config.state_directory,
    device.device_id + ".json",
  );
  let ledger;
  try {
    ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (ledger?.request_id !== request.request_id) {
    // A crash after this point must never cause this request to execute twice.
    ledger = { request_id: request.request_id, status: "attempting" };
    saveLedger(ledgerPath, ledger);
    try {
      await restart();
      ledger.status = "restart_started";
    } catch {
      ledger.status = "failed";
    }
    saveLedger(ledgerPath, ledger);
  }
  await post("result", {
    request_id: request.request_id,
    status: ledger.status === "restart_started" ? "restart_started" : "failed",
  });
}
async function main(filename) {
  const config = readConfig(filename);
  if (retiredRecoveryOrigin(config.api_origin)) return;
  const release = acquireHostLock(path.dirname(config.state_directory));
  if (!release) return; // Another poll or managed deployment owns the hypervisor.
  let failed = false;
  try {
    for (const device of config.devices) {
      try {
        await pollDevice(config, device);
      } catch {
        failed = true;
        console.error("VM recovery check failed for " + device.device_id);
      }
    }
  } finally {
    release();
  }
  if (failed) process.exitCode = 1;
}
// Atomic host-wide exclusion. Stale locks require an operator to verify that the
// former poll/deploy has stopped before removing them; never steal a live lock.
function acquireHostLock(root) {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const lock = path.join(root, "operation.lock");
  try {
    fs.mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code === "EEXIST") return null;
    throw error;
  }
  return () => fs.rmdirSync(lock);
}
module.exports = {
  readConfig,
  retiredRecoveryOrigin,
  signedPost,
  saveLedger,
  restartVm,
  pollDevice,
  acquireHostLock,
};
if (require.main === module) {
  if (process.argv.length !== 3) {
    console.error("Usage: managed-vm-recovery.cjs <host-config.json>");
    process.exitCode = 1;
  } else
    main(process.argv[2]).catch(() => {
      console.error("Host recovery check failed");
      process.exitCode = 1;
    });
}
