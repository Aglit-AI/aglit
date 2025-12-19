package test

import (
	"context"
	"fmt"
	"os"

	"github.com/Aglit-AI/sdk-go/generated/desktop"
)

func ExampleCreateChat() {
	cfg := desktop.NewConfiguration()
	base := os.Getenv("AGLIT_DESKTOP_BASE_URL")
	if base != "" {
		cfg.Servers = desktop.ServerConfigurations{{URL: base}}
	} else if port := (func() string {
		if p := os.Getenv("SERVER_PORT"); p != "" {
			return p
		}
		if p := os.Getenv("PORT"); p != "" {
			return p
		}
		return ""
	})(); port != "" {
		cfg.Servers = desktop.ServerConfigurations{{URL: "http://127.0.0.1:" + port}}
	}
	api := desktop.NewChatsApi(desktop.NewAPIClient(cfg))

	body := desktop.CreateChatRequest{
		AgentId:     "root-agent",
		InitialText: "Hello from sdk-go test",
	}
	chat, _, err := api.CreateChat(context.Background()).CreateChatRequest(body).Execute()
	if err != nil {
		panic(err)
	}
	fmt.Println("chat id", chat.Chat.GetId())
}
