## @aglit-ai/mobile-app

The mobile client wraps the existing Aglit web experience in a lightweight [React Native](https://reactnative.dev/) container. Right now the app renders the production web UI inside a secure WebView so the home page, authentication, and agent controls stay in sync with the web surface.

### Getting started

```bash
nvm use # aligns with the workspace .nvmrc (Node 20.x)
cd packages/mobile-app
npm install
# First time on the connected physical iPhone: build and install the native dev client
pnpm run ios:device:physical

# Subsequent runs
pnpm run dev
```

### Lean physical-iPhone HMR

For routine React Native/TypeScript iteration on the connected iPhone, run:

```bash
pnpm --dir packages/mobile-app run dev:physical-ios
```

This reuses the installed development client, starts Metro with one worker, creates the host bridge proxy that makes Metro reachable from the iPhone, and leaves Xcode builds off. It never starts an iOS Simulator. Keep the command running for Fast Refresh/HMR. If the host bridge is slow to confirm launch, Metro stays running; open the installed Aglit AI dev client on the phone manually.

Use `pnpm --dir packages/mobile-app run ios:device:physical` only when native dependencies or native iOS project files changed and the physical-device app must be rebuilt. Use the workspace-pinned Node 20 for that native build path.

### Environment Configuration

The app uses production-shaped API endpoints by default, including local
Metro/dev-client runs. Physical-device testing uses the same public API/device-api
path as production instead of silently calling localhost runtime routes.

- `.env.development` - Local development support values; API endpoints are overridden to production-shaped defaults unless explicitly requested
- `.env.production` - Production builds (points to `app.aglit.ai`)

```bash
# Development mode (Metro/dev client, production-shaped API/device-api endpoints)
pnpm run dev

# Production environment file
pnpm run dev:prod

# Explicit local proxy endpoint test only
pnpm run dev -- --local-endpoints
```

You can also override specific variables inline:

```bash
EXPO_PUBLIC_API_BASE_URL="https://staging.aglit.ai/api" pnpm run dev
```

- `EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID` is optional and falls back to the Web client ID. Set it when you have a dedicated Android OAuth client so `expo run:android` and Google sign-in on physical devices use the correct package fingerprint.
- Mobile error logs are forwarded to the public telemetry endpoint (`EXPO_PUBLIC_API_BASE_URL/telemetry`) and are production-only by default (`EXPO_PUBLIC_ENVIRONMENT=production` plus `EXPO_PUBLIC_DATADOG_LOGS_ENABLED=1`).
- Sensitive values (emails, local file paths, UUIDs, tokens/secrets) are redacted before mobile error logs are sent.

### Notes

- `pnpm run start`, `pnpm run dev`, and `pnpm run dev:client` start Metro only. They never query, boot, open, build for, or launch an iOS Simulator.
- Development tooling targets Node 18–20 (the repo ships a `.nvmrc` pinned to Node 20.16.0).
- From the repo root you can run `pnpm run ios:device --prefix packages/mobile-app`; inside the package use `pnpm run ios:device`. This reuses/starts Metro, builds via Xcode for `iphoneos`, installs with `devicectl`, and launches the app on a connected physical iPhone. `ios`, `build:ios`, and `ios:device:native` deliberately use this same physical-device path. Simulator destinations are unsupported.
- Tokens and session data from the web experience are bridged into the native layer. Refresh tokens are stored securely with `expo-secure-store`, and the app transparently refreshes Google access tokens before they expire.
- `App.tsx` keeps navigation inside the main domain and opens external links with the native browser.
- The package is Expo-managed. `pnpm run ios` is intentionally wired to the physical-device-only runner; `pnpm run android` and `pnpm run web` retain their platform-specific behavior.
