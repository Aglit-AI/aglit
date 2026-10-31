# Update Tool

Use `PUT /user/tools/:toolId` to update metadata, schemas, or security settings.
Creates a new git commit for version tracking.

> **OpenAPI Reference:** See `updateTool` operation in `packages/types/schema/tools-api.openapi.yaml`
> for request/response schemas including `inputSchema` and `outputSchema` examples.

```bash
SERVER_PORT=${SERVER_PORT:-49217}
API="http://127.0.0.1:${SERVER_PORT}"

curl -sS -X PUT "${API}/user/tools/${TOOL_ID}" \
  -H "Content-Type: application/json" \
  -d '{
    "tool": {
      "id": "'"${TOOL_ID}"'",
      "name": "Docs Demo Tool",
      "description": "Echo and uppercase text.",
      "categories": ["Shell"],
      "type": "script",
      "providerId": "custom",
      "inputSchema": {
        "type": "object",
        "properties": {
          "message": {
            "type": "string",
            "description": "Text to print"
          }
        },
        "required": ["message"]
      },
      "body": {
        "kind": "code",
        "filePath": "main.sh",
        "language": "bash",
        "documentation": "Simple echo script"
      }
    },
    "testCases": []
  }'
```
