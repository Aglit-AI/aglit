// Pseudocode integration test for generated C++ client (cpprestsdk)
// Requires the generated client code to be built/linked; adjust includes/types as needed.
#include <iostream>
#include "generated/desktop/api/ChatsApi.h"

int main() {
    utility::string_t base = utility::conversions::to_string_t(
      std::getenv("AGLIT_DESKTOP_BASE_URL")
        ? std::getenv("AGLIT_DESKTOP_BASE_URL")
        : ""
    );
    if (base.empty()) {
      const char* port = std::getenv("SERVER_PORT");
      if (!port || !*port) port = std::getenv("PORT");
      if (port && *port) {
        base = U("http://127.0.0.1:") + utility::conversions::to_string_t(port);
      }
    }
    auto cfg = std::make_shared<ApiClient>();
    cfg->getConfiguration()->setBasePath(base);
    auto api = std::make_shared<ChatsApi>(cfg);

    auto body = std::make_shared<CreateChatRequest>();
    body->setAgentId(U("root-agent"));
    body->setInitialText(U("Hello from sdk-cpp test"));

    try {
        auto resp = api->createChat(body).get();
        std::wcout << U("chat id ") << resp.getChat()->getId() << std::endl;
    } catch (const std::exception &e) {
        std::cerr << "createChat failed: " << e.what() << std::endl;
        return 1;
    }
    return 0;
}
