## @aglit-ai/sdk-cpp

C++ client scaffold generated from the Aglit AI OpenAPI specs.

- Generated code lives in `generated/` (desktop + tools) using the `cpp-restsdk` template.
- Generation: `pnpm --filter @aglit-ai/sdk run generate:languages -- --langs cpp --run`.
- Build: see `CMakeLists.txt` (expects cpprestsdk available).
- Distribution options: Conan recipe, vcpkg port, or CMake package + GitHub release. Add the desired packaging files here.
- Requires the Aglit AI desktop app/API running locally (set `SERVER_PORT`/`PORT`/`AGLIT_DESKTOP_BASE_URL`).

### Install

```bash
cmake -S ./generated/desktop -B ./generated/desktop/build
cmake --build ./generated/desktop/build
```

### Example: create chat (root agent)

```cpp
// Pseudocode using generated C++ client (cpprestsdk)
#include "CppRestOpenAPIClient/ApiClient.h"
#include "CppRestOpenAPIClient/api/ChatsApi.h"
#include "CppRestOpenAPIClient/model/CreateChatRequest.h"

int main() {
    auto cfg = std::make_shared<ApiClient>();
    cfg->getConfiguration()->setBasePath("http://127.0.0.1:49217");
    auto api = std::make_shared<ChatsApi>(cfg);

    auto body = std::make_shared<CreateChatRequest>();
    body->setEmployeeId(U("root-agent"));
    body->setInitialText(U("Hello from @aglit-ai/sdk-cpp"));

    auto resp = api->createChat(body).get();
    std::wcout << U("chat id ") << resp.getChat()->getId() << std::endl;
}
```
