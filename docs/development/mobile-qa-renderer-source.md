# Standalone Android QA renderer source

The Android `qa` build embeds standalone JavaScript with `dev=false` and keeps React Native developer support disabled. To qualify a changed shared renderer without changing that startup mode, an authorized QA shell build can set the Gradle property `AGLIT_QA_NATIVE_RUNTIME_UI_URL` to its configured trusted HTTPS origin.

The property accepts an HTTPS origin only, with no credentials, path, query or fragment. The native `MobileRuntimeUiSourceModule` exposes this read-only composition value to the app. The app validates it again and opens `/setup/local-employee?client=mobile` at that origin. It cannot be selected by a webpage, route parameter, launch intent or persisted user preference. Setting this property requires a native shell rebuild; changing the shared renderer afterward uses its existing source server.

The default value is empty. Release and debug builds expose no QA source even if the QA property is supplied. Without a QA source, the existing development override and remote surface selection apply. This does not enable Metro or embedded Expo devtools, change `scriptURL`, or bypass framework startup guards.

Only the native runtime document uses this source selection. Public API, account session, browser account and OAuth origins retain their independent configuration. Do not move their tokens, cookies or profiles to the renderer origin. The existing native runtime bridge still pins its document origin, checks document identity and the private capability token, and restricts navigation. The renderer URL is trusted native composition, not a grant of additional native operations.

For acceptance, qualify the actual rebuilt shell and embedded JavaScript hashes, confirm standalone startup without a Metro connection or devtools exception, and inspect the loaded renderer revision. Exercise ordinary settings save, reopen and cold persisted readback through the native bridge. Preserve existing accounts, pairing, history and original session identities. Source compilation or an HTTP 200 alone does not establish UI acceptance.
