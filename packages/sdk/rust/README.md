## @aglit-ai/sdk-rust

Rust client package (crates.io target).

- Generated clients land in `generated/` via `pnpm --filter @aglit-ai/sdk run generate:languages -- --langs rust --run`.
- Add your `Cargo.toml` here and include generated sources in the crate.
- Publish target: crates.io (`cargo publish`).

Notes:
- Specs come from `@aglit-ai/types/schema/api.openapi.yaml` and `tools-api.openapi.yaml`.
- Keep generation in the release flow to avoid stale clients.
