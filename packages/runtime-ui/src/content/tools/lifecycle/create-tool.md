# Create Tool

`POST /user/tools` creates a new tool record. After creation, upload implementation files
to `<user-data>/tools/<tool-id>/` via `/system/write-tool-file`.

> **OpenAPI Reference:** See `createTool` operation in `packages/types/schema/tools-api.openapi.yaml`
> for full request/response schemas and examples (shell tool, browser tool).

```bash
SERVER_PORT=${SERVER_PORT:-49217}
API="http://127.0.0.1:${SERVER_PORT}"

CREATE_RESPONSE=$(curl -sS -X POST "${API}/user/tools" \
  -H "Content-Type: application/json" \
  -d '{
    "tool": {
      "name": "Docs Demo Tool",
      "description": "Echoes the provided text.",
      "categories": ["Shell"],
      "type": "script",
      "providerId": "custom",
      "body": {
        "kind": "code",
        "filePath": "main.sh",
        "language": "bash",
        "documentation": "Simple echo script"
      }
    },
    "testCases": []
  }')
TOOL_ID=$(echo "${CREATE_RESPONSE}" | jq -r '.id')

# Write the implementation file
curl -sS -X POST "${API}/system/write-tool-file" \
  -H "Content-Type: application/json" \
  -d '{
    "toolId": "'"${TOOL_ID}"'",
    "filePath": "main.sh",
    "content": "#!/bin/bash\nset -euo pipefail\nprintf \"%s\n\" \"$1\"",
    "makeExecutable": true
  }'
```
