import { randomUUID } from "node:crypto";
import { container } from "tsyringe";
import {
  readManagedDeviceIdentity,
  signedManagedDeviceRequest,
} from "@aglit-ai/crypto/managed-device-request";
import {
  createPublicApiClient,
  type PublicApiRouteInput,
} from "@aglit-ai/public-api-client";
import { getPublicApiBaseUrl } from "../../config/remote-config";
import { FileStorageManager } from "../core/file-storage-manager";
import { RemoteAccessService } from "../remote/remote-access-service";
import { resolveWorkspaceScope } from "../tool/first-party-providers/system/tools/workspace-scope";
import { getManagedWorkspaceDeviceAssignments } from "../workspace/workspace-service";
import type { ToolExecutionContext } from "../tool/tool-provider-types";
import { resolveEmployeeActor } from "./employee-directory";

/** Queue on the public control plane; never dispatch through the offline guest. */
export async function requestEmployeeVmRestart(
  employeeId: string,
  requestId: string | undefined,
  context?: ToolExecutionContext,
): Promise<Record<string, unknown>> {
  if (!context?.employeeId || context.employeeTaskDelegation)
    throw new Error("Recovery requires a local employee session");
  const storage = container.resolve(FileStorageManager);
  const sourceDeviceId = await container
    .resolve(RemoteAccessService)
    .getRegisteredDeviceId();
  const workspace = await resolveWorkspaceScope(storage, {}, context);
  if (!workspace.workspaceId) throw new Error("Employee team unavailable");
  const assignments = await getManagedWorkspaceDeviceAssignments(
    storage,
    workspace.workspaceId,
    sourceDeviceId,
  );
  if (
    !resolveEmployeeActor(assignments, context.employeeId, sourceDeviceId) ||
    !assignments.some((entry) => entry.employeeId === employeeId)
  )
    throw new Error("Same-team employee required");
  const identity = readManagedDeviceIdentity(
    storage.userDataPath,
    sourceDeviceId,
  );
  const body: PublicApiRouteInput<"/device-recovery/restarts"> = {
    employee_id: employeeId,
    request_id: requestId ?? context.id ?? randomUUID(),
  };
  const url = new URL(
    createPublicApiClient({ baseUrl: getPublicApiBaseUrl() }).resolveUrl(
      "/device-recovery/restarts",
      body,
    ),
  );
  const result = await signedManagedDeviceRequest({
    baseUrl: url.origin,
    path: url.pathname,
    method: "POST",
    deviceId: sourceDeviceId,
    privateKey: identity.privateKey,
    body,
  });
  return { success: true, action: "restart_vm", ...result };
}
