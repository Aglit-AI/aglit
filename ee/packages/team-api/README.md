# @aglit-ai/ee-team-api

Team features for the public-api Cloudflare Worker, under the
[Aglit Enterprise License](../../LICENSE).

- `src/worker-entry.ts` is the hosted Worker entry. It registers the hosted team
  edition (`@aglit-ai/ee-edition`) and re-exports the core Worker and every
  Durable Object class unchanged. Pointing a wrangler `main` at it changes no
  route, binding or migration.
- The core entry, `packages/public-api/src/worker/public-api-worker.ts`, never
  imports this package. Built from the core entry, the Worker uses the free-tier
  defaults in `packages/edition-spi`.

Which deployments start here is switched one environment at a time (Dev first,
then Staging, then Production with approval); see `ee/README.md`.

Check it with `pnpm --dir ee/packages/team-api run type-check`.
