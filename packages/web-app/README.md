# Web App - Aglit AI

This package contains two separate React applications:

1. **Landing Page (aglit.ai)** - Marketing website on port 5173
2. **Authenticated App (app.aglit.ai)** - OAuth-protected remote access on port 6173

## Development

```bash
# Landing page (aglit.ai) - Port 5173
pnpm run dev

# Authenticated app (app.aglit.ai) - Port 6173
pnpm run dev:app

# Build for production
pnpm run build       # Landing page → dist/
pnpm run build:app   # Authenticated app → dist-app/

# Preview production builds
pnpm run preview
pnpm run preview:app
```

## Deployment

The website is deployed to Cloudflare Pages using local commands.

### Required Analytics Env

- `VITE_WEB_GA_MEASUREMENT_ID`: GA4 Measurement ID for the `aglit.ai` web property.
  Do not reuse the desktop app GA stream ID here.

### Deploy Commands

```bash
# Build and deploy to Cloudflare Pages
pnpm run deploy

# Full production release (version bump + push + deploy)
pnpm run deploy:production
```

### Manual Deployment Steps

1. **Build the application**:
   ```bash
   pnpm run build
   ```

2. **Deploy to Cloudflare Pages**:
   ```bash
   wrangler pages deploy dist --project-name=aglit-ai
   ```

3. **Version Management** (optional):
   ```bash
   # Bump version and create git tag
   pnpm run release:patch  # or release:minor, release:major

   # Push changes to remote
   pnpm run release:push
   ```

## Security

### ⚠️ CRITICAL: OAuth Cookie Domain Isolation

**NEVER set OAuth cookies on the `aglit.ai` domain!**

**Why**: User-controlled subdomains (`*.aglit.ai`) are used for:
- MCP server tunnels (e.g., `user-mcp-123.aglit.ai`)
- Dedicated chat URLs (e.g., `user-chat-456.aglit.ai`)

If OAuth cookies are set on `.aglit.ai`, malicious users can access them via their subdomain and steal credentials.

**Correct Architecture**:
- OAuth cookies MUST be set ONLY on `app.aglit.ai` (never on `aglit.ai`)
- Landing page (`aglit.ai`) is public and unauthenticated
- Authenticated app (`app.aglit.ai`) uses OAuth-protected proxy endpoints
- Worker validates OAuth token and proxies to user's desktop tunnel

### Production Build Security

The production builds are configured to:
- Strip React DevTools metadata
- Remove file paths and debug information
- Minify and optimize code
- Disable source maps
- Drop console logs and debugger statements

See `vite.config.ts` and `vite.config.app.ts` for security configurations.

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

### Authenticated App (app.aglit.ai)
- **Framework**: React 18 with TypeScript
- **Build Tool**: Vite 5
- **Config**: `vite.config.app.ts`
- **Entry**: `app.html` → `src/app-main.tsx` → `src/AppRouter.tsx`
- **Port**: 6173 (development)
- **Output**: `dist-app/`
- **Domain**: https://app.aglit.ai
- **Purpose**: OAuth-protected remote access to user's agents and chats
- **Routes**:
  - `/agents` - Lists user's public agents (via `/api/users/agents-proxy`)
  - `/chats` - Lists user's conversations (via `/api/users/chats-proxy`)

### Shared
- **Styling**: Tailwind CSS
- **Deployment**: Cloudflare Pages
