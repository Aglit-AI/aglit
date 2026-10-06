import { callLocalSdkIpc } from "@aglit-ai/sdk";
import { container } from "tsyringe";
import { AglitTool } from "./aglit-tool";
import { resolveWorkspaceScope } from "./workspace-scope";
jest.mock("@aglit-ai/sdk", () => ({ callLocalSdkIpc: jest.fn() }));
jest.mock("./workspace-scope", () => ({ resolveWorkspaceScope: jest.fn() }));
const context = { id: "test", agentId: "source", sessionId: "existing" } as any;
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(container, "resolve").mockReturnValue({} as any);
  (resolveWorkspaceScope as jest.Mock).mockResolvedValue({
    workspaceId: "team-workspace",
  });
  (callLocalSdkIpc as jest.Mock).mockResolvedValue({ success: true });
});
afterEach(() => jest.restoreAllMocks());
it("reads team resources without asking the caller for a workspace", async () => {
  const result = await new AglitTool().execute(
    { action: "get_resources" },
    context,
  );
  expect(result.isError).not.toBe(true);
  expect(resolveWorkspaceScope).toHaveBeenCalledWith({}, {}, context);
  expect(callLocalSdkIpc).toHaveBeenCalledWith(
    expect.objectContaining({
      method: "GET",
      path: "/workspaces/team-workspace/resources",
    }),
  );
});
it.each(["workspaceId", "workspace_id", "unexpected"])(
  "rejects unknown scope or input %s before publication",
  async (field) => {
    const result = await new AglitTool().execute(
      { action: "publish", [field]: "foreign" },
      context,
    );
    expect(result.isError).toBe(true);
    expect(resolveWorkspaceScope).not.toHaveBeenCalled();
    expect(callLocalSdkIpc).not.toHaveBeenCalled();
  },
);
it("keeps team setup discovery available before scope configuration is repaired", async () => {
  (resolveWorkspaceScope as jest.Mock).mockRejectedValue(
    new Error("ambiguous"),
  );
  const result = await new AglitTool().execute(
    { action: "list_references" },
    context,
  );
  expect(result.isError).not.toBe(true);
  expect(resolveWorkspaceScope).not.toHaveBeenCalled();
  expect(callLocalSdkIpc).toHaveBeenCalledWith(
    expect.objectContaining({ path: "/workspaces" }),
  );
});
