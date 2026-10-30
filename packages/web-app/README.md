# Web App - Aglit AI

This package contains two separate React applications:

1. **Landing Page (aglit.ai)** - Marketing website on port 5173
2. **Authenticated App (console.aglit.ai)** - OAuth-protected remote access on port 6173

## Development

```bash
# Landing page (aglit.ai) - Port 5173
pnpm run dev

# Authenticated app (console.aglit.ai) - Port 6173
pnpm run dev:app

# Authenticated app with local Vite routes proxied to production public API
pnpm run dev:app:prod-proxy

# Build for production
pnpm run build       # Landing page → dist/
pnpm run build:app   # Authenticated app → dist-app/

# Preview production builds
pnpm run preview
pnpm run preview:app
```

## Deployment

The package owns both production Cloudflare Pages projects: `aglit-home` serves
`aglit.ai`, and `aglit-app` serves `app.aglit.ai`. Both local and Pipeline builds
overwrite the same real output slots under `~/.aglit-ai/pipelines/web-app/current/`
(`dist` and `dist-app`). Vite caches also stay under this Web Pipeline directory.
The builder and publisher reject symlinked or foreign-owned output directories.
The package CD queue runs the same build and default deployment commands.

The `build` and `build-app` Nx targets run without output caching because each
site's `release.json` embeds its exact source revision. Restoring an earlier
revision's compiled output would fail the deployment identity check even when
the application source is unchanged. Shared `build-dependencies` output remains
cached. Build both sites from the selected revision; never relabel cached output
or create a separate full output cache for each commit.

### Deploy Commands

```bash
# Build both sites, then deploy their existing output
pnpm run build
pnpm run deploy

# Alias for the same deployment, with no version bump or Git push
pnpm run deploy:production
```

Deployment snapshots both final `index.html` files, their `release.json` source
identities, and their local script, stylesheet and module preload references
before the first upload. Both identities must match checkout HEAD and any admitted
package CD source. The existing security scan and authenticated Wrangler publishers
then run in order. After each upload, bounded HTTPS reads at that site's production
origin must match every frozen content hash before the next site can publish.
The check compares exact decoded bytes, follows no redirects, sends no credentials,
and does not normalize HTML. It verifies entry content, not every lazy chunk or SEO
route, nor an authenticated application journey.

A failed verification leaves the deployment unconfirmed and exits unsuccessfully.
Preserve the original publication and inspect it before retrying; the verifier
neither rolls back nor retries an upload. No build runs during deployment.

## Security

### ⚠️ CRITICAL: OAuth Cookie Domain Isolation

**NEVER set OAuth cookies on the `aglit.ai` domain!**

**Why**: User-controlled subdomains (`*.aglit.ai`) are used for:
- MCP server tunnels (e.g., `user-mcp-123.aglit.ai`)
- Dedicated chat URLs (e.g., `user-chat-456.aglit.ai`)

If OAuth cookies are set on `.aglit.ai`, malicious users can access them via their subdomain and steal credentials.

**Correct Architecture**:
- OAuth cookies MUST be set ONLY on `console.aglit.ai` (never on `aglit.ai`)
- Landing page (`aglit.ai`) is public and unauthenticated
- Authenticated app (`console.aglit.ai`) uses OAuth-protected proxy endpoints
- Worker validates OAuth token and proxies to user's desktop tunnel

### Production Build Security

The production builds are configured to:
- Strip React DevTools metadata
- Remove file paths and debug information
- Minify and optimize code
- Disable source maps
- Drop console logs and debugger statements

See `vite.config.ts` and `vite.config.app.ts` for security configurations.

## Production Public API Proxy

Use `pnpm run dev:app:prod-proxy` when the app shell should run locally on the
Vite dev server while `/api`, `/auth`, `/remote-access`, and related public API
routes proxy to `https://console.aglit.ai`. The browser client still uses local
relative URLs, so routing, cookies, and remote-access paths exercise the same
local app code path instead of navigating directly to production URLs.

The proxy target can also be selected explicitly with
`AGLIT_PUBLIC_API_PROXY_TARGET=production`. Direct overrides still work:
`PUBLIC_API_URL` or `AGLIT_LOCAL_PUBLIC_API_ORIGIN` take precedence.

## Architecture

### Landing Page (aglit.ai)
- **Framework**: React 18 with TypeScript
- **Build Tool**: Vite 5
- **Config**: `vite.config.ts`
- **Entry**: `index.html` → `src/main.tsx`
- **Port**: 5173 (development)
- **Output**: `dist/`
- **Domain**: https://aglit.ai
- **Purpose**: Marketing website, public and unauthenticated

### Authenticated App (console.aglit.ai)
- **Framework**: React 18 with TypeScript
- **Build Tool**: Vite 5
- **Config**: `vite.config.app.ts`
- **Entry**: `app.html` → `src/app-main.tsx` → `src/AppRouter.tsx`
- **Port**: 6173 (development)
- **Output**: `dist-app/`
- **Domain**: https://console.aglit.ai
- **Purpose**: OAuth-protected remote access to user's agents and chats
- **Routes**:
  - `/agents` - Lists user's public agents (via `/api/users/agents-proxy`)
  - `/chats` - Lists user's conversations (via `/api/users/chats-proxy`)

### Shared
- **Styling**: Tailwind CSS
- **Deployment**: Cloudflare Pages


## Landing-page pipelines and teams guides

`src/pages/HomeOperationsSections.tsx` owns the public `#pipelines` and `#teams`
sections. The hero links to both sections; product links open the existing
Pipelines and Teams entry points and retain their normal authentication.
The sections explain workflows and membership without fetching private device,
repository, or team data into the marketing page.

The pipeline example follows the package-config migration in progress: a stage
references a package script, and its workflows choose either a package command
or a plain-language agent instruction. The landing page explicitly labels
package configs, agent workflows, and device registration as in development.
Remove that status only after the device-API migration has deployed and its
customer flow is verified. The example is illustrative and does not run commands.

Teams guidance describes the existing administrator invitation flow. Pending
invitations grant no access; accepted membership grants access to the team agents.
Read access alone does not authorize membership changes. Avoid suggesting that
team creation, granular per-agent grants, or one-click team provisioning exists
in this management UI.
