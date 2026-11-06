## @aglit-ai/sdk-go

Go client scaffold generated from the Aglit AI OpenAPI specs.

- Generated code lives in `generated/` (desktop + tools).
- Module path: `github.com/Aglit-AI/sdk-go`.
- Generation: `pnpm --filter @aglit-ai/sdk run generate:languages -- --langs go --run`.
- Publish: tag the repo so `go get github.com/Aglit-AI/sdk-go@vX.Y.Z` works (or push to your Go proxy).
- Requires the Aglit AI desktop app/API running locally (set `SERVER_PORT`/`PORT`/`AGLIT_DESKTOP_BASE_URL`).

### Install

```bash
go get github.com/Aglit-AI/sdk-go/desktop@latest
```

### Example: create chat (root agent)

```go
package main

import (
  "context"
  "fmt"
  desktop "github.com/Aglit-AI/sdk-go/desktop"
)

func main() {
  cfg := desktop.NewConfiguration()
  cfg.Servers = desktop.ServerConfigurations{{URL: "http://127.0.0.1:49217"}}
  api := desktop.NewChatsApi(desktop.NewAPIClient(cfg))

  chat, _, err := api.CreateChat(context.Background()).CreateChatRequest(desktop.CreateChatRequest{
    EmployeeId:     "root-agent",
    InitialText: "Hello from @aglit-ai/sdk-go",
  }).Execute()
  if err != nil {
    panic(err)
  }
  fmt.Println("chat id", chat.Chat.GetId())
}
```
