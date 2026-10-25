# Mobile app display name

The installed iOS and Android app uses **Aglit** beneath its Home Screen or launcher icon. Store listing titles are managed separately in App Store Connect and Google Play; changing the installed label must not rename those listings. The longer product title remains **Aglit: Your Assistant's Mini Computers**.

Keep these installed-name inputs aligned:

- `packages/mobile-app/app.json`: `expo.name`, used when Expo generates native projects.
- `packages/mobile-app/ios/AglitAI/Info.plist`: `CFBundleDisplayName`, used by the committed iOS project.
- `packages/mobile-app/android/app/src/main/res/values/strings.xml`: `app_name`, referenced by the application label in AndroidManifest.xml.

Changing these fields requires a new native build and installation before the phone label updates. Preserve bundle identifiers, Android package names, executable names, URL schemes, subscription products, and store listing titles.
