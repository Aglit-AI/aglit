## @aglit-ai/sdk-java

Java client package (Maven Central target).

- Generated clients land in `generated/` via `pnpm --filter @aglit-ai/sdk run generate:languages -- --langs java --run`.
- Add your `pom.xml` here and wire `generated/` as sources/resources.
- Publish target: Maven Central (via OSSRH).

Notes:
- Specs come from `@aglit-ai/types/schema/api.openapi.yaml` and `tools-api.openapi.yaml`.
- Keep generation in the release flow to avoid stale clients.
