## @aglit-ai/sdk-cpp

C++ client package (Conan/vcpkg or CMake package).

- Generated clients land in `generated/` via `pnpm --filter @aglit-ai/sdk run generate:languages -- --langs cpp --run`.
- Choose your distribution channel:
  - Conan recipe + upload to Artifactory/conan-center.
  - vcpkg port + registry feed.
  - CMake package config + GitHub release.

Notes:
- Specs come from `@aglit-ai/types/schema/api.openapi.yaml` and `tools-api.openapi.yaml`.
- Template used: `cpp-restsdk` (swap in your preferred generator if needed).
