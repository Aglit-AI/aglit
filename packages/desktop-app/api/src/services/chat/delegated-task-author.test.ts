import type { Task } from "@aglit-ai/types";
import { delegatedTaskExecution } from "../devices/canonical-employee-task";
import { employeeTaskOwnership } from "@aglit-ai/types/employee-task-delegation";
import {
  getDelegatedTaskAuthor,
  getEmployeeCoordinationAuthor,
} from "./delegated-task-author";
import {
  getTaskContinuationAuthor,
  withTaskContinuationAuthor,
} from "./task-continuation-author";

jest.mock("../workspace/workspace-service", () => ({
  getManagedWorkspaceDeviceAssignments: jest.fn(),
  getManagedWorkspaceAgent: jest.fn(),
}));
import {
  getManagedWorkspaceDeviceAssignments,
  getManagedWorkspaceAgent,
} from "../workspace/workspace-service";

const scope = {
  version: 1 as const,
  managerEmployeeId: "mike",
  employeeId: "agle",
  sourceDeviceId: "manager-device",
  targetDeviceId: "employee-device",
  workspaceId: "workspace",
  agentId: "agle-agent",
  originSessionId: "manager-chat",
  employeeTaskId: `et-${"a".repeat(40)}`,
  requestId: "request",
};
const assignments = [
  {
    employeeId: "mike",
    agentId: "mike-agent",
    primaryLaptopDeviceId: "manager-device",
  },
  {
    employeeId: "agle",
    agentId: "agle-agent",
    primaryLaptopDeviceId: "employee-device",
    managerEmployeeId: "mike",
  },
  {
    employeeId: "peer",
    agentId: "peer-agent",
    primaryLaptopDeviceId: "peer-device",
    managerEmployeeId: "mike",
  },
];
function task(input = scope): Task {
  return {
    id: input.employeeTaskId,
    workspaceId: input.workspaceId,
    delegatedExecution: delegatedTaskExecution(input, "mike-agent", "employee"),
    sequence: {
      tool: {
        config: {
          agentId: input.agentId,
          metadata: { employeeTaskDelegation: input },
        },
      },
    },
  } as Task;
}
const storage = {} as Parameters<typeof getDelegatedTaskAuthor>[1];
beforeEach(() => {
  jest.clearAllMocks();
  (getManagedWorkspaceDeviceAssignments as jest.Mock).mockResolvedValue(
    assignments,
  );
  (getManagedWorkspaceAgent as jest.Mock).mockResolvedValue({ name: "Mike" });
});
test("initial employee request carries the manager author without changing execution ownership", async () => {
  const author = await getDelegatedTaskAuthor(task(), storage);
  const context = {
    ...withTaskContinuationAuthor(
      { id: "execution", agentId: "agle-agent", sessionId: "employee-chat" },
      author,
    ),
  };
  expect(getTaskContinuationAuthor(context)).toEqual({
    kind: "agent",
    id: "mike-agent",
    displayName: "Mike",
    role: "manager",
  });
  expect(context.agentId).toBe("agle-agent");
  expect(context.sessionId).toBe("employee-chat");
});
test("a same-team peer laptop carries its signed agent identity as the author", async () => {
  const peerScope = { ...scope, sourceDeviceId: "peer-device" };
  (getManagedWorkspaceAgent as jest.Mock).mockResolvedValueOnce({
    name: "Peer",
  });
  await expect(
    getDelegatedTaskAuthor(task(peerScope), storage),
  ).resolves.toEqual({
    kind: "agent",
    id: "peer-agent",
    displayName: "Peer",
    role: "teammate",
  });
});
test("ordinary task metadata cannot opt into manager authorship", async () => {
  const ordinary = task();
  delete ordinary.delegatedExecution;
  expect(await getDelegatedTaskAuthor(ordinary, storage)).toBeUndefined();
  expect(getManagedWorkspaceDeviceAssignments).not.toHaveBeenCalled();
});
test.each([
  "managerAgentId",
  "managerDeviceId",
  "employeeAgentId",
  "taskId",
] as const)("rejects a mismatched persisted %s", async (field) => {
  const invalid = task();
  invalid.delegatedExecution![field] = "unrelated";
  await expect(getDelegatedTaskAuthor(invalid, storage)).rejects.toThrow(
    "assignment",
  );
});
test("rejects a reassigned employee", async () => {
  (getManagedWorkspaceDeviceAssignments as jest.Mock).mockResolvedValue([
    assignments[0],
    { ...assignments[1], managerEmployeeId: "other-manager" },
  ]);
  await expect(getDelegatedTaskAuthor(task(), storage)).rejects.toThrow(
    "assignment",
  );
});
test("rejects ownership metadata that disagrees with the task agent", async () => {
  const invalid = task();
  (invalid.sequence.tool.config as { agentId: string }).agentId = "other-agent";
  await expect(getDelegatedTaskAuthor(invalid, storage)).rejects.toThrow(
    "ownership",
  );
});
test("requires the complete persisted delegation rather than an arbitrary author label", async () => {
  const invalid = task();
  (invalid.sequence.tool.config as any).metadata.employeeTaskDelegation = {
    ...employeeTaskOwnership(scope),
    author: { displayName: "Spoofed" },
  };
  await expect(getDelegatedTaskAuthor(invalid, storage)).rejects.toThrow();
});

test("continuations use the current authenticated teammate, not the original manager", async () => {
  (getManagedWorkspaceAgent as jest.Mock).mockResolvedValueOnce({
    name: "Peer",
  });
  await expect(
    getEmployeeCoordinationAuthor(
      { ...scope, sourceDeviceId: "peer-device" },
      storage,
    ),
  ).resolves.toEqual({
    kind: "agent",
    id: "peer-agent",
    displayName: "Peer",
    role: "teammate",
  });
  await expect(
    getEmployeeCoordinationAuthor(
      { ...scope, sourceDeviceId: "unknown-device" },
      storage,
    ),
  ).rejects.toThrow("assignment");
});

test("an authenticated report can follow up in its manager task under its own identity", async () => {
  (getManagedWorkspaceAgent as jest.Mock).mockResolvedValueOnce({
    name: "Agle",
  });
  await expect(
    getEmployeeCoordinationAuthor(
      {
        ...scope,
        employeeId: "mike",
        sourceDeviceId: "employee-device",
        targetDeviceId: "manager-device",
        agentId: "mike-agent",
      },
      storage,
    ),
  ).resolves.toEqual({
    kind: "agent",
    id: "agle-agent",
    displayName: "Agle",
    role: "teammate",
  });
});

test("source chat provenance must belong to the authenticated sending employee", async () => {
  const origin = {
    kind: "chat" as const,
    title: "Source chat",
    agentId: "peer-agent",
    sessionId: "peer-chat",
    deviceId: "peer-device",
    workspaceId: "workspace",
  };
  const peerScope = {
    ...scope,
    sourceDeviceId: "peer-device",
    senderOrigin: origin,
  };
  await expect(
    getEmployeeCoordinationAuthor(peerScope, storage),
  ).resolves.toMatchObject({
    id: "peer-agent",
    origin,
  });
  await expect(
    getEmployeeCoordinationAuthor(
      { ...peerScope, senderOrigin: { ...origin, agentId: "mike-agent" } },
      storage,
    ),
  ).rejects.toThrow("authenticated employee");
});

test("authenticated workspace colleagues can continue across reporting managers", async () => {
  (getManagedWorkspaceDeviceAssignments as jest.Mock).mockResolvedValue([
    { ...assignments[1], managerEmployeeId: "different-manager" },
    { ...assignments[2], managerEmployeeId: "another-manager" },
  ]);
  (getManagedWorkspaceAgent as jest.Mock).mockResolvedValue({ name: "Peer" });
  await expect(
    getEmployeeCoordinationAuthor(
      { ...scope, sourceDeviceId: "peer-device" },
      storage,
    ),
  ).resolves.toEqual({
    kind: "agent",
    id: "peer-agent",
    displayName: "Peer",
    role: "teammate",
  });
});

test.each([
  { employeeId: "missing-employee" },
  { agentId: "unassigned-agent" },
  { targetDeviceId: "unassigned-device" },
])(
  "coordination still binds the recipient to its current workspace assignment: %o",
  async (change) => {
    await expect(
      getEmployeeCoordinationAuthor({ ...scope, ...change }, storage),
    ).rejects.toThrow("assignment");
  },
);
