import { TOOL_SCHEMAS } from "@aglit-ai/types";
import { validateGeneratedToolInput } from "./tool-input-schema-validation";

it("exposes no workspace input selectors in generated ordinary tool actions", () => {
  const violations: string[] = [];
  function inspect(schema: any, trail: string) {
    if (!schema || typeof schema !== "object") return;
    for (const key of Object.keys(schema.properties ?? {}))
      if (/workspace/i.test(key)) violations.push(`${trail}.${key}`);
    for (const key of schema.required ?? [])
      if (/workspace/i.test(key)) violations.push(`${trail}.required.${key}`);
    for (const kind of ["oneOf", "anyOf", "allOf"])
      for (const child of schema[kind] ?? []) inspect(child, trail);
  }
  for (const [id, tool] of Object.entries(TOOL_SCHEMAS))
    for (const [action, schema] of Object.entries(
      tool.actionInputSchemas ?? {},
    ))
      inspect(schema, `${id}.${action}`);
  expect(violations).toEqual([]);
});

it.each([
  ["p1_employee", { action: "list" }],
  ["p1_employee", { action: "list_tasks" }],
  ["p1_agent", { action: "list" }],
  ["p1_tool", { action: "list" }],
  ["p1_workspaces", { action: "get_resources" }],
  ["p1_workspaces", { action: "publish" }],
  ["p1_task", { action: "run", taskId: "existing" }],
])(
  "accepts %s without a workspace and rejects caller overrides",
  (id, args) => {
    expect(validateGeneratedToolInput(id as string, args)).toEqual({
      ok: true,
    });
    for (const field of [
      "workspaceId",
      "workspace_id",
      "default_workspace_id",
      "strict_workspace_scope",
    ]) {
      expect(
        validateGeneratedToolInput(id as string, {
          ...args,
          [field]: "foreign",
        }).ok,
      ).toBe(false);
    }
  },
);
