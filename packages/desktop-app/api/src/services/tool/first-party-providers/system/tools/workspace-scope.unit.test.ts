import { promises as fs } from "fs";
import {
  getManagedWorkspaceDeviceAssignments,
  listPackageReferences,
} from "../../../../workspace/workspace-service";
import { resolveWorkspaceScope } from "./workspace-scope";

jest.mock("fs", () => ({ promises: { readFile: jest.fn() } }));
jest.mock("../../../../workspace/workspace-service", () => ({
  listPackageReferences: jest.fn(),
  getManagedWorkspaceDeviceAssignments: jest.fn(),
}));
jest.mock("../../../../chat/session-config-utils", () => ({
  getLocalSessionDeviceId: () => "current-device",
}));
const storage = {
  getFullFilePath: jest.fn(() => "/session-config.json"),
} as any;
const context = { agentId: "source", sessionId: "existing-chat" } as any;
const references = listPackageReferences as jest.Mock;
const readFile = fs.readFile as jest.Mock;
beforeEach(() => {
  jest.clearAllMocks();
  references.mockResolvedValue([]);
  (getManagedWorkspaceDeviceAssignments as jest.Mock).mockResolvedValue([]);
  readFile.mockRejectedValue(new Error("absent"));
});

it("ignores the existing session workspace and resolves the assigned device team", async () => {
  readFile.mockResolvedValue(JSON.stringify({  }));
  references.mockResolvedValue([
    { id: "team-b", enabled: true },
    { id: "team-a", enabled: true },
  ]);
  (getManagedWorkspaceDeviceAssignments as jest.Mock).mockImplementation(async (_storage, id) =>
    [{ primaryLaptopDeviceId: id === 'team-a' ? 'current-device' : 'another-device' }]
  );
  await expect(resolveWorkspaceScope(storage, {}, context)).resolves.toEqual({
    defaultWorkspaceId: "team-a",
    workspaceIdSource: "device",
  });
});
it("resolves one configured workspace without a caller selector", async () => {
  references.mockResolvedValue([
    { id: "team-a", enabled: true },
    { id: "retired", enabled: false },
  ]);
  await expect(resolveWorkspaceScope(storage, {}, context)).resolves.toEqual({
    defaultWorkspaceId: "team-a",
    workspaceIdSource: "default",
  });
});
it("routes sessionless settings to the single configured device team without a selector", async () => {
  references.mockResolvedValue([{ id: "team-a" }, { id: "team-b" }]);
  (getManagedWorkspaceDeviceAssignments as jest.Mock).mockImplementation(
    async (_storage, id) => [
      {
        primaryLaptopDeviceId:
          id === "team-a" ? "current-device" : "another-device",
      },
    ],
  );
  await expect(resolveWorkspaceScope(storage, {}, context)).resolves.toEqual({
    defaultWorkspaceId: "team-a",
    workspaceIdSource: "device",
  });
});
it("rejects ambiguous references instead of guessing by company or freshness", async () => {
  references.mockResolvedValue([
    { id: "team-a", companyId: "aglit.ai", slug: "aglit-workspace" },
    { id: "team-b" },
  ]);
  await expect(resolveWorkspaceScope(storage, {}, context)).rejects.toThrow(
    "ambiguous",
  );
});
it.each([{  }, { _defaultWorkspaceId: "foreign" }])(
  "ignores caller overrides while resolving configured team data: %j",
  async (args) => {
    references.mockResolvedValue([{ id: 'team-a', enabled: true }]);
    await expect(resolveWorkspaceScope(storage, args, context)).resolves.toMatchObject({  });
    expect(readFile).not.toHaveBeenCalled();
    expect(references).toHaveBeenCalled();
  },
);
