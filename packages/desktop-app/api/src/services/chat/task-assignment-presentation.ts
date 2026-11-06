import { promises as fs } from "node:fs";
import path from "node:path";
import { projectEmployeeRosterPresentation } from "./employee-roster-presentation";
import { projectTaskMessagePresentation } from "./task-message-presentation";

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const strings = (value: unknown, keys: string[]) =>
  Object.fromEntries(
    keys.flatMap((key) => {
      const text = record(value)[key];
      return typeof text === "string" && text.length <= 8000
        ? [[key, text]]
        : [];
    }),
  );

/** Bounded backend presentation, excluding nested results, task prompts, and requester data. */
export function projectTaskAssignmentPresentation(
  meta: unknown,
): Record<string, unknown> {
  const roster = {
    ...projectEmployeeRosterPresentation(meta),
    ...projectTaskMessagePresentation(meta),
  };
  const employeeTask = record(record(meta).employeeTask);
  const handoff = strings(employeeTask.handoff, [
    "task_id",
    "task_name",
    "manager_name",
    "employee_name",
  ]);
  if (!handoff.task_id) return roster;
  const employee = strings(employeeTask.employee, [
    "chatPath",
    "employeeId",
    "deviceId",
    "sessionId",
  ]);
  // Older canonical receipts kept the session inside the employee result. Require
  // that it describes the exact backend-generated link before retaining it.
  const legacySessionId = strings(record(employeeTask.employee).result, [
    "sessionId",
  ]).sessionId;
  if (
    !employee.sessionId &&
    legacySessionId &&
    employee.deviceId &&
    employee.chatPath ===
      `/devices/${encodeURIComponent(employee.deviceId)}/chats/${encodeURIComponent(legacySessionId)}`
  ) {
    employee.sessionId = legacySessionId;
  }
  const navigation =
    employee.chatPath &&
    employee.sessionId &&
    employee.employeeId &&
    employee.deviceId &&
    employee.chatPath ===
      `/devices/${encodeURIComponent(employee.deviceId)}/chats/${encodeURIComponent(employee.sessionId)}`
      ? {
          kind: "chat" as const,
          path: employee.chatPath,
          sessionId: employee.sessionId,
          employeeId: employee.employeeId,
          deviceId: employee.deviceId,
        }
      : undefined;
  return {
    ...roster,
    ...(navigation ? { navigation } : {}),
    employeeTask: {
      handoff,
      employeeDisplayName: strings(employeeTask, ["employeeDisplayName"])
        .employeeDisplayName,
      manager: strings(employeeTask.manager, ["ticketId"]),
      employee,
    },
  };
}

/** Repair old lightweight rows from their exact own audit artifact, without full-tool hydration. */
export async function readTaskAssignmentPresentation(options: {
  sessionPath: string;
  toolUseFilePath?: string;
  executionId: string;
  toolName: string;
  arguments: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const messageAction =
    (options.toolName === "p1_chat" &&
      ["send_message", "queue_message"].includes(
        String(options.arguments.action),
      )) ||
    (options.toolName === "p1_task" && options.arguments.action === "continue");
  if (
    (!messageAction &&
      options.toolName !== "p1_task" &&
      options.toolName !== "p1_employee") ||
    (!messageAction &&
      options.arguments.action !== "list_employees" &&
      options.arguments.action !== "list" &&
      (!["create", "run", "continue"].includes(
        String(options.arguments.action),
      ) ||
        typeof options.arguments.employee_id !== "string")) ||
    !options.toolUseFilePath ||
    !/^[A-Za-z0-9_-]+$/.test(options.executionId)
  )
    return {};
  try {
    const directory = await fs.realpath(
      path.join(options.sessionPath, "tool-use"),
    );
    const filename = await fs.realpath(options.toolUseFilePath);
    if (
      path.dirname(filename) !== directory ||
      !path.basename(filename).endsWith(`_${options.executionId}.json`) ||
      (await fs.stat(filename)).size > 8 * 1024 * 1024
    )
      return {};
    const artifact = record(JSON.parse(await fs.readFile(filename, "utf8")));
    const request = record(artifact.request);
    const args = record(request.arguments);
    if (
      request.toolName !== options.toolName ||
      args.action !== options.arguments.action ||
      args.employee_id !== options.arguments.employee_id ||
      (messageAction &&
        [
          "session_id",
          "employee_id",
          "task_id",
          "taskId",
          "message",
          "objective",
          "employee_instructions",
          "user_summary",
        ].some((key) => args[key] !== options.arguments[key]))
    )
      return {};
    const response = record(artifact.response);
    return response.isError === true
      ? {}
      : projectTaskAssignmentPresentation(response._meta);
  } catch {
    return {};
  }
}
