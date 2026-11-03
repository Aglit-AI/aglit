# Mobile app display name

The installed iOS and Android app uses **Aglit** beneath its Home Screen or launcher icon. The requested full Apple mobile listing name is **Aglit: Your AI's Mini Computer**. App Store Connect app-information localizations supply that title separately from the installed label; changing `CFBundleDisplayName` alone does not update Apple's app record or TestFlight listing. Use the original mobile record (`6754395814`, `ai.aglit.mobile`) for both iOS and macOS. Keep `packages/mobile-app` and `packages/host-app` separate, producing independent iOS and Mac packages. The macOS-only listing (`6826745396`, `ai.aglit.desktop.store`) is retired as a submission target; retain its history and installed data. See [shared Apple identity migration](../apple-shared-identity.md).

Keep these installed-name inputs aligned:

- `packages/mobile-app/app.json`: `expo.name`, used when Expo generates native projects.
- `packages/mobile-app/ios/AglitAI/Info.plist`: `CFBundleDisplayName`, used by the committed iOS project.
- `packages/mobile-app/android/app/src/main/res/values/strings.xml`: `app_name`, referenced by the application label in AndroidManifest.xml.

Changing these fields requires a new native build and installation before the phone label updates. Preserve bundle identifiers, Android package names, executable names, URL schemes and subscription products.

The admitted Aglit iOS package production step updates and reads back the name on
the one editable app-information record after attaching its processed build and
before submitting review. This happens after canceling an older pending review;
approved/live app information is preserved. Apple's currently published record
may retain its old name until Apple accepts the updated metadata. Google Play
listing metadata is managed separately.
