# Web App - Aglit AI

Marketing website for Aglit AI, built with React, Vite, and TypeScript.

## Development

```bash
# Start development server
npm run dev

# Build for production
npm run build

# Preview production build
npm run preview
```

## Deployment

The website is deployed to Cloudflare Pages using local commands.

### Deploy Commands

```bash
# Build and deploy to Cloudflare Pages
npm run deploy

# Full production release (version bump + push + deploy)
npm run deploy:production
```

### Manual Deployment Steps

1. **Build the application**:
   ```bash
   npm run build
   ```

2. **Deploy to Cloudflare Pages**:
   ```bash
   wrangler pages deploy dist --project-name=aglit-ai
   ```

3. **Version Management** (optional):
   ```bash
   # Bump version and create git tag
   npm run release:patch  # or release:minor, release:major

   # Push changes to remote
   npm run release:push
   ```

## Security

The production build is configured to:
- Strip React DevTools metadata
- Remove file paths and debug information
- Minify and optimize code
- Disable source maps

See `vite.config.ts` for security configurations.

## Architecture

- **Framework**: React 18 with TypeScript
- **Build Tool**: Vite 5
- **Styling**: Tailwind CSS
- **Deployment**: Cloudflare Pages
- **Domain**: https://aglit.ai
