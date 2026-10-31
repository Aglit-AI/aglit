# Delete Tool

Deleting a tool removes both the metadata entry and its git-backed directory beneath
`<user-data>/tools/<tool-id>/`. Append `?version=<n>` to delete a specific revision instead.

> **OpenAPI Reference:** See `deleteTool` operation in `packages/types/schema/tools-api.openapi.yaml`

```bash
SERVER_PORT=${SERVER_PORT:-49217}
API="http://127.0.0.1:${SERVER_PORT}"

# Remove the entire tool
curl -sS -X DELETE "${API}/user/tools/${TOOL_ID}" >/dev/null

# Remove only version 2
curl -sS -X DELETE "${API}/user/tools/${TOOL_ID}?version=2" >/dev/null
```
