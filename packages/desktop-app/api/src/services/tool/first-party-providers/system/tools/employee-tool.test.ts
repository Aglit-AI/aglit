import { container } from "tsyringe";
import {
  executeEmployeeTaskOperation,
  getManagedEmployeeComputerLoad,
  listManagedEmployees,
} from "../../../../devices/employee-task-dispatch";
import { scopeEmployeeTaskResult } from "../../../../devices/employee-task-result";
import { EmployeeTool } from "./employee-tool";

jest.mock("../../../../devices/employee-task-dispatch", () => ({
  executeEmployeeTaskOperation: jest.fn(),
  getManagedEmployeeComputerLoad: jest.fn(),
  listManagedEmployees: jest.fn(),
}));
jest.mock("../../../../devices/employee-task-discovery", () => ({
  listEmployeeTasks: jest.fn(),
}));
jest.mock("../../../../devices/employee-task-result", () => ({
  scopeEmployeeTaskResult: jest.fn((_result, reference) => ({ reference })),
}));
jest.mock("../../../../task/task-service", () => ({
  TaskService: class TaskService {},
}));

const reference = {
  delegation: { employeeTaskId: "et-task" },
  parentTaskId: "parent",
  employeeDisplayName: "Agle",
  updatedAt: "2026-09-18T00:00:00.000Z",
};

beforeEach(() => {
  jest.clearAllMocks();
});

it("uses authenticated context for roster discovery without a workspace selector", async () => {
  const list = listManagedEmployees as jest.Mock;
  list.mockResolvedValue({ success: true, self: null, employees: [] });
  const context = { id: "directory-read", agentId: "manager" } as any;

  await new EmployeeTool().execute({ action: "list" }, context);

  expect(list).toHaveBeenCalledWith(context, false);
});

it.each([
  "workspace_id",
  "workspaceId",
  "default_workspace_id",
  "strict_workspace_scope",
])(
  "rejects caller workspace input %s before roster or task effects",
  async (field) => {
    const result = await new EmployeeTool().execute(
      { action: "list", [field]: "foreign-team" },
      { id: "rejected-read", agentId: "manager" } as any,
    );
    expect(result.isError).toBe(true);
    expect(listManagedEmployees).not.toHaveBeenCalled();
    expect(executeEmployeeTaskOperation).not.toHaveBeenCalled();
  },
);

it("atomically starts or queues a newly created employee task", async () => {
  const execute = executeEmployeeTaskOperation as jest.Mock;
  execute
    .mockResolvedValueOnce({ content: [], _meta: { employeeTask: reference } })
    .mockResolvedValueOnce({
      content: [],
      _meta: {
        employeeTask: reference,
        result: { action: "run", sessionId: "employee-chat" },
      },
    });
  jest.spyOn(container, "resolve").mockReturnValue({
    getDelegatedTaskForExecution: jest
      .fn()
      .mockResolvedValue({ id: "et-task" }),
  } as any);

  await new EmployeeTool().execute(
    { action: "create", employee_id: "agle", name: "Investigate issue" },
    {
      id: "create-execution",
      agentId: "manager",
      sessionId: "manager-chat",
    } as any,
  );

  expect(execute).toHaveBeenNthCalledWith(
    2,
    { action: "run", employee_id: "agle", taskId: "et-task", focus: false },
    expect.objectContaining({ id: "create-execution:employee-auto-run" }),
  );
  expect(scopeEmployeeTaskResult).toHaveBeenCalledWith(
    expect.objectContaining({
      _meta: expect.objectContaining({
        result: expect.objectContaining({ sessionId: "employee-chat" }),
      }),
    }),
    reference,
    { id: "et-task" },
    "manager",
  );
});

it("does not send a second mutation when employee create already admitted a durable run", async () => {
  const execute = executeEmployeeTaskOperation as jest.Mock;
  execute.mockResolvedValueOnce({
    content: [],
    _meta: {
      employeeTask: reference,
      result: {
        action: "run",
        status: "started",
        runId: "run-1",
        sessionId: "employee-chat",
      },
    },
  });
  jest.spyOn(container, "resolve").mockReturnValue({
    getDelegatedTaskForExecution: jest
      .fn()
      .mockResolvedValue({ id: "et-task" }),
  } as any);

  await new EmployeeTool().execute(
    { action: "create", employee_id: "agle", name: "Atomic employee launch" },
    {
      id: "atomic-create",
      agentId: "manager",
      sessionId: "manager-chat",
    } as any,
  );

  expect(execute).toHaveBeenCalledTimes(1);
});

it("retries auto-run once when exact recovery proves the delegated task is still draft", async () => {
  const execute = executeEmployeeTaskOperation as jest.Mock;
  execute
    .mockResolvedValueOnce({ content: [], _meta: { employeeTask: reference } })
    .mockResolvedValueOnce({
      content: [],
      _meta: {
        employeeTask: reference,
        result: { action: "get", task: { id: "et-task", status: "draft" } },
      },
    })
    .mockResolvedValueOnce({
      content: [],
      _meta: {
        employeeTask: reference,
        result: { action: "run", runId: "run-1", sessionId: "employee-chat" },
      },
    });
  jest.spyOn(container, "resolve").mockReturnValue({
    getDelegatedTaskForExecution: jest
      .fn()
      .mockResolvedValue({ id: "et-task" }),
  } as any);

  await new EmployeeTool().execute(
    { action: "create", employee_id: "agle", name: "Retry safe launch" },
    {
      id: "create-retry",
      agentId: "manager",
      sessionId: "manager-chat",
    } as any,
  );

  expect(execute).toHaveBeenCalledTimes(3);
  expect(execute).toHaveBeenNthCalledWith(
    3,
    { action: "run", employee_id: "agle", taskId: "et-task", focus: false },
    expect.objectContaining({ id: "create-retry:employee-auto-run-retry" }),
  );
});

it("scopes a created delegation through the exact local delegated-task lookup", async () => {
  const execute = executeEmployeeTaskOperation as jest.Mock;
  execute
    .mockResolvedValueOnce({ content: [], _meta: { employeeTask: reference } })
    .mockResolvedValueOnce({
      content: [],
      _meta: {
        employeeTask: reference,
        result: { action: "run", sessionId: "employee-chat" },
      },
    });
  const getDelegatedTaskForExecution = jest
    .fn()
    .mockResolvedValue({ id: "et-task" });
  const getTaskForExecution = jest.fn().mockResolvedValue(null);
  jest.spyOn(container, "resolve").mockReturnValue({
    getDelegatedTaskForExecution,
    getTaskForExecution,
  } as any);

  await new EmployeeTool().execute(
    { action: "create", employee_id: "agle", name: "Verify exact lookup" },
    {
      id: "create-exact",
      agentId: "manager",
      sessionId: "manager-chat",
    } as any,
  );

  expect(getDelegatedTaskForExecution).toHaveBeenCalledWith("et-task");
  expect(getTaskForExecution).not.toHaveBeenCalled();
});

it("does not start a second run when a create retries an existing delegation", async () => {
  const execute = executeEmployeeTaskOperation as jest.Mock;
  execute.mockResolvedValueOnce({
    content: [{ type: "text", text: "Existing delegation" }],
    _meta: {
      employeeTask: reference,
      employeeTaskCreateDisposition: "existing",
    },
  });
  jest.spyOn(container, "resolve").mockReturnValue({
    getDelegatedTaskForExecution: jest
      .fn()
      .mockResolvedValue({ id: "et-task" }),
  } as any);

  await new EmployeeTool().execute(
    { action: "create", employee_id: "agle", name: "Investigate issue" },
    {
      id: "retry-execution",
      agentId: "manager",
      sessionId: "manager-chat",
    } as any,
  );

  expect(execute).toHaveBeenCalledTimes(1);
});

it("preserves the employee auto-run failure instead of replacing it with a canonical-task error", async () => {
  const execute = executeEmployeeTaskOperation as jest.Mock;
  const failedRun = {
    isError: true,
    content: [{ type: "text", text: "Signed employee creation was rejected" }],
    _meta: { employeeTask: reference },
  };
  execute
    .mockResolvedValueOnce({ content: [], _meta: { employeeTask: reference } })
    .mockResolvedValueOnce(failedRun);
  const getDelegatedTaskForExecution = jest.fn();
  jest
    .spyOn(container, "resolve")
    .mockReturnValue({ getDelegatedTaskForExecution } as any);

  await expect(
    new EmployeeTool().execute(
      { action: "create", employee_id: "agle", name: "Expose failure" },
      {
        id: "failed-create",
        agentId: "manager",
        sessionId: "manager-chat",
      } as any,
    ),
  ).resolves.toBe(failedRun);
  expect(getDelegatedTaskForExecution).not.toHaveBeenCalled();
});

it("returns an ID-less continuation lookup decision without requiring a receipt", async () => {
  (executeEmployeeTaskOperation as jest.Mock).mockResolvedValueOnce({
    content: [{ type: "text", text: "No matching task" }],
    _meta: {
      result: { success: true, action: "continue", decision: "create_new" },
    },
  });

  const result = await new EmployeeTool().execute(
    {
      action: "continue",
      employee_id: "agle",
      objective: "Investigate a new issue",
      send_follow_up: false,
    },
    {
      id: "lookup-execution",
      agentId: "manager",
      sessionId: "manager-chat",
    } as any,
  );

  expect(result._meta?.result).toMatchObject({ decision: "create_new" });
});

it("returns one read-only employee computer load snapshot without creating a task", async () => {
  (getManagedEmployeeComputerLoad as jest.Mock).mockResolvedValue({
    success: true,
    action: "computer_load",
    employee: { employee_id: "agle", name: "Agle" },
    capacity: { status: "available", device: { cpu_percent: 18 } },
  });

  const result = await new EmployeeTool().execute(
    { action: "computer_load", employee_id: "agle" },
    {
      id: "load-execution",
      agentId: "manager",
      sessionId: "manager-chat",
    } as any,
  );

  expect(getManagedEmployeeComputerLoad).toHaveBeenCalledWith(
    "agle",
    expect.objectContaining({ agentId: "manager" }),
  );
  expect(result._meta?.result).toMatchObject({
    action: "computer_load",
    capacity: { status: "available" },
  });
  expect(executeEmployeeTaskOperation).not.toHaveBeenCalled();
});

it("cancels the existing employee task once and returns its scoped receipt without launching work", async () => {
  const execute = executeEmployeeTaskOperation as jest.Mock;
  const result = {
    content: [],
    _meta: {
      employeeTask: reference,
      result: {
        success: true,
        action: "cancel",
        taskId: "et-task",
        cancelled: true,
      },
    },
  };
  execute.mockResolvedValue(result);
  jest.spyOn(container, "resolve").mockReturnValue({
    getDelegatedTaskForExecution: jest
      .fn()
      .mockResolvedValue({ id: "et-task" }),
  } as any);
  const args = {
    action: "cancel",
    employee_id: "agle",
    taskId: "et-task",
    reason: "Superseded by urgent work",
  };
  const context = {
    id: "cancel-execution",
    agentId: "manager",
    sessionId: "manager-chat",
  } as any;
  await new EmployeeTool().execute(args, context);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute).toHaveBeenCalledWith(args, context);
  expect(scopeEmployeeTaskResult).toHaveBeenCalledWith(
    result,
    reference,
    { id: "et-task" },
    "manager",
  );
});
