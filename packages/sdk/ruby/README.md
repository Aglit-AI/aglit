## @aglit-ai/sdk-ruby

Ruby client scaffold generated from the Aglit AI OpenAPI specs.

- Generated code lives in `generated/` (desktop + tools).
- Add a gemspec (e.g., `aglit-ai-sdk-ruby.gemspec`) and point it at `generated/`.
- Generation: `pnpm --filter @aglit-ai/sdk run generate:languages -- --langs ruby --run`.
- Publish: `gem build` then `gem push` with your RubyGems credentials.
- Requires the Aglit AI desktop app/API running locally (set `SERVER_PORT`/`PORT`/`AGLIT_DESKTOP_BASE_URL`).

### Install

```bash
gem install openapi_client
```

### Example: create chat (root agent)

```ruby
require 'openapi_client'

config = OpenapiClient::Configuration.new
config.base_path = "http://127.0.0.1:49217"
api = OpenapiClient::ChatsApi.new(OpenapiClient::ApiClient.new(config))

body = OpenapiClient::CreateChatRequest.new(
  employeeId: 'root-agent',
  initialText: 'Hello from @aglit-ai/sdk-ruby'
)
resp = api.create_chat(body)
puts "chat id #{resp.chat&.id}"
```
