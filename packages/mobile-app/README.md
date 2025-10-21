## @aglit-ai/mobile-app

The mobile client wraps the existing Aglit web experience in a lightweight [React Native](https://reactnative.dev/) container. Right now the app renders the production web UI inside a secure WebView so the home page, authentication, and agent controls stay in sync with the web surface.

### Getting started

```bash
nvm use # aligns with the workspace .nvmrc (Node 20.x)
npm install
npm run dev --workspace=@aglit-ai/mobile-app
```

By default the app loads `https://aglit.ai`. To point the WebView at a different environment, set `EXPO_PUBLIC_WEB_APP_URL` before starting Expo. Use `npm run dev --workspace=@aglit-ai/mobile-app` for a warm start or swap in `npm run start --workspace=@aglit-ai/mobile-app` to clear Metro's cache:

```bash
EXPO_PUBLIC_WEB_APP_URL="https://staging.aglit.ai" npm run dev --workspace=@aglit-ai/mobile-app
```

### Notes

- `npm run dev` automatically installs Expo Go into the running iOS simulator on macOS. Set `EXPO_SKIP_IOS_CLIENT=1` if you want to skip that bootstrap step.
- Development tooling targets Node 18–20 (the repo ships a `.nvmrc` pinned to Node 20.16.0).
- `npm run ios:device --workspace=@aglit-ai/mobile-app` boots Metro in dev-client mode, builds via Xcode, installs with `devicectl`, and then launches the app on the connected iPhone. Set `EXPO_DEV_SERVER_HOST=tunnel` if you need a reverse proxy, `EXPO_IOS_DEVICE` to force a specific device name or UDID, or use `npm run ios:device:native --workspace=@aglit-ai/mobile-app` for the raw Expo command.
- Tokens and session data from the web experience are bridged into the native layer. Refresh tokens are stored securely with `expo-secure-store`, and the app transparently refreshes Google access tokens before they expire.
- `App.tsx` keeps navigation inside the main domain and opens external links with the native browser.
- The package is Expo-managed, so you can use `npm run ios`, `npm run android`, or `npm run web` from the same workspace.
