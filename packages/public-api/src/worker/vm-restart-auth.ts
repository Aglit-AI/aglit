import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import {
  employeeTeamPublicKeys,
  selectEmployeeTeamAssignments,
} from "@aglit-ai/types/employee-task-delegation";
import workspaces from "../../../pipeline-app/data/generated-enterprise-workspaces.json";
import managedRaw from "../../../pipeline-app/data/managed-device-registry.json";
import { normalizeManagedDeviceRegistry } from "./managed-device-registry-types";
import { verifyThirdPartyDeviceRequest } from "./third-party-api/device-signature-auth";

export type VmRestartPrincipal = {
  operation: "enqueue" | "poll" | "result";
  deviceId: string;
  sourceDeviceId: string;
  nonce: string;
  nonceExpiresAt: number;
  body: Record<string, string>;
};
const ROUTES = new Map<string, VmRestartPrincipal["operation"]>([
  ["/api/device-recovery/restarts", "enqueue"],
  ["/api/device-recovery/poll", "poll"],
  ["/api/device-recovery/result", "result"],
] as const);
const ID = /^[A-Za-z0-9._:-]{1,128}$/;

/** Exact signed routes only. Called by the consolidated pre-dispatch boundary. */
export async function authenticateVmRestartRequest(
  request: Request,
): Promise<VmRestartPrincipal | Response | null> {
  const url = new URL(request.url);
  const operation = ROUTES.get(url.pathname);
  if (!operation) return null;
  const deny = (status: number, error: string) =>
    Response.json({ error }, { status });
  if (request.method !== "POST") return deny(405, "Method not allowed");
  if (url.search) return deny(400, "Recovery does not accept query scope");
  const sourceDeviceId = request.headers.get("x-aglit-device-id") ?? "";
  if (!sourceDeviceId)
    return deny(401, "Enrolled employee device signature required");
  try {
    // These exact routes terminate here. Bound bytes while consuming the body,
    // rather than buffering an arbitrarily large input before rejecting it.
    const reader = request.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 1024) {
          await reader.cancel();
          return deny(400, "Recovery request too large");
        }
        chunks.push(chunk.value);
      }
    }
    const bytes = Buffer.concat(chunks);
    const raw = new TextDecoder().decode(bytes);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return deny(400, "Invalid recovery JSON");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return deny(400, "Invalid recovery request");
    const body = parsed as Record<string, string>;
    const expected =
      operation === "enqueue"
        ? ["employee_id", "request_id"]
        : operation === "result"
          ? ["request_id", "status"]
          : [];
    if (
      Object.keys(body).length !== expected.length ||
      Object.keys(body).some((key) => !expected.includes(key)) ||
      expected.some((key) => typeof body[key] !== "string") ||
      (body.request_id !== undefined && !ID.test(body.request_id)) ||
      (body.employee_id !== undefined && !ID.test(body.employee_id)) ||
      (operation === "result" &&
        !["restart_started", "failed"].includes(body.status))
    ) {
      return deny(400, "Invalid or unknown recovery input");
    }
    const teams = workspaces.workspaces.filter(
      (entry) =>
        "employeeTeams" in entry &&
        entry.employeeTeams?.some(
          (team) =>
            team.managerDeviceId === sourceDeviceId ||
            team.icDeviceIds.includes(sourceDeviceId),
        ),
    );
    if (teams.length !== 1) return deny(403, "Employee team is unavailable");
    const workspace = teams[0];
    const assignments = selectEmployeeTeamAssignments(
      "deviceAssignments" in workspace
        ? (workspace.deviceAssignments ?? [])
        : [],
      "employeeTeams" in workspace ? (workspace.employeeTeams ?? []) : [],
      sourceDeviceId,
    );
    const keys = employeeTeamPublicKeys(assignments);
    const signed = await verifyThirdPartyDeviceRequest({
      request,
      bodySha256: createHash("sha256").update(bytes).digest("hex"),
      expectedPath: url.pathname,
      trustedPublicKeys: keys,
      env: {},
    });
    if (!signed.ok) return deny(signed.status, signed.code);
    const caller = assignments.find(
      (entry) => entry.primaryLaptopDeviceId === signed.deviceId,
    );
    const target =
      operation === "enqueue"
        ? assignments.find((entry) => entry.employeeId === body.employee_id)
        : caller;
    if (!caller || !target || !keys.has(target.primaryLaptopDeviceId))
      return deny(403, "Same-team employee required");
    const registry = normalizeManagedDeviceRegistry(managedRaw);
    const device = registry.find(
      (entry) => entry.deviceId === target.primaryLaptopDeviceId,
    );
    const source = registry.find((entry) => entry.deviceId === signed.deviceId);
    if (
      !device ||
      device.runtimeTarget === "host" ||
      !device.vmName ||
      !["mac", "win"].includes(device.platform) ||
      device.remoteAccess?.enabled === false ||
      source?.remoteAccess?.enabled === false
    )
      return deny(403, "Managed VM recovery unavailable");
    const nonce = createHash("sha256")
      .update(
        JSON.stringify([
          signed.deviceId,
          request.headers.get("x-aglit-request-nonce"),
        ]),
      )
      .digest("hex");
    return {
      operation,
      deviceId: device.deviceId!,
      sourceDeviceId: signed.deviceId,
      body,
      nonce,
      nonceExpiresAt:
        Date.parse(request.headers.get("x-aglit-request-timestamp")!) +
        5 * 60_000,
    };
  } catch {
    return deny(503, "Recovery authorization unavailable");
  }
}
