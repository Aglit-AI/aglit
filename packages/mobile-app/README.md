## @aglit-ai/mobile-app

The mobile client wraps the existing Aglit web experience in a lightweight [React Native](https://reactnative.dev/) container. Right now the app renders the production web UI inside a secure WebView so the home page, authentication, and agent controls stay in sync with the web surface.

### Getting started

```bash
nvm use # aligns with the workspace .nvmrc (Node 20.x)
cd packages/mobile-app
npm install
# First time per simulator: install the native dev client
npx expo run:ios --simulator "iPhone 17 Pro" --dev-client

# Subsequent runs
pnpm run dev
```

By default the app loads `https://aglit.ai`. To point the WebView at a different environment, set `EXPO_PUBLIC_WEB_APP_URL` before starting Metro. Use `pnpm run dev` for a warm start or swap in `pnpm run start` to clear Metro's cache:

```bash
EXPO_PUBLIC_WEB_APP_URL="https://staging.aglit.ai" pnpm run dev
```

### Notes

- `pnpm run dev` automatically installs Expo Go into the running iOS simulator on macOS. Set `EXPO_SKIP_IOS_CLIENT=1` if you want to skip that bootstrap step.
- Development tooling targets Node 18–20 (the repo ships a `.nvmrc` pinned to Node 20.16.0).
- From the repo root you can run `pnpm run ios:device --prefix packages/mobile-app`; inside the package use `pnpm run ios:device`. This boots Metro in dev-client mode, builds via Xcode, installs with `devicectl`, and launches the app on the connected iPhone. Set `EXPO_DEV_SERVER_HOST=tunnel` if you need a reverse proxy, `EXPO_IOS_DEVICE` to force a specific device name or UDID, or use `pnpm run ios:device:native` for the raw Expo command.
- Tokens and session data from the web experience are bridged into the native layer. Refresh tokens are stored securely with `expo-secure-store`, and the app transparently refreshes Google access tokens before they expire.
- `App.tsx` keeps navigation inside the main domain and opens external links with the native browser.
- The package is Expo-managed, so you can use `pnpm run ios`, `pnpm run android`, or `pnpm run web` from the same workspace.
