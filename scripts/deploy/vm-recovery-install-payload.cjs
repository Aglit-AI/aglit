"use strict";
const fs = require("node:fs");
const path = require("node:path");
function buildPayload(targets, apiOrigin) {
  return {
    apiOrigin,
    guestTargets: targets.map((target) => ({
      deviceId: target.deviceId,
      vmName: target.vmName,
      deviceIdentity: {
        privateKeyBase64: target.deviceIdentity?.privateKeyBase64,
      },
    })),
    pollerSource: fs.readFileSync(
      path.join(__dirname, "managed-vm-recovery.cjs"),
      "utf8",
    ),
    installerSource: fs.readFileSync(
      path.join(__dirname, "install-managed-vm-recovery.cjs"),
      "utf8",
    ),
  };
}
module.exports = { buildPayload };
if (require.main === module) {
  let data = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    data += chunk;
  });
  process.stdin.on("end", () => {
    const targets = JSON.parse(Buffer.from(data.trim(), "base64").toString());
    process.stdout.write(
      JSON.stringify(
        buildPayload(targets, process.argv[2] || "https://console.aglit.ai/"),
      ),
    );
  });
}
