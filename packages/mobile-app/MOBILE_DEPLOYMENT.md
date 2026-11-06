# Mobile App Deployment Guide

## Overview

- **iOS** - Builds locally with Xcode (unlimited, no EAS quota)
- **Android** - Builds locally with Gradle (unlimited, no EAS quota). EAS cloud available as fallback.

## Package build and deploy

Run `pnpm run build` and then `pnpm run deploy` from this package. On macOS these
commands select iOS; use `-- --android` to select Android explicitly. Deployment
uploads the saved, SHA-256-checked artifact from the same source commit and never
rebuilds it. `deploy:production` additionally requests store review. For iOS it
explicitly selects automatic publication after Apple approval; TestFlight-only
deployment keeps its existing behavior. The iOS release command verifies Apple's
release option against the selected build before submitting for review.

The iOS package build preserves the committed marketing version and reserves a
fresh integer build number using authenticated App Store Connect build history,
the committed native build, and the durable reservation in
`~/.aglit-ai/release-artifacts/ios/`. The existing heavy build lease serializes
allocation. Failed and build-only attempts consume their reserved numbers;
upload-only retries use the original IPA and its actual metadata.

Before archiving, the package runs the existing pinned CocoaPods 1.16.2
`pod install --deployment` command. CocoaPods reuses its installed Pods and caches;
the package does not clean them or require a separate manual installation step.
Generated app-project integration remains in place through archive/export. The
reviewed `Podfile.lock` must remain identical. The app project, native Info.plist
and lockfile are restored byte-for-byte after export or a normal build exception,
composing with the temporary `CFBundleVersion`/`CURRENT_PROJECT_VERSION` update.
If the source commit or those files change outside this build, restoration stops
and preserves the files for inspection. Marketing
versions in `package.json` and `app.json` are never rewritten by this path. Missing
ASC authentication or unconfirmed build history blocks allocation. There is no
clock-derived fallback.

```bash
cd packages/mobile-app
pnpm run build -- --ios
pnpm run deploy:testflight
# For an explicitly requested App Store review submission:
pnpm run deploy:production -- --ios
```

The native Xcode/CocoaPods toolchain and signing must already be available.
The package owns native dependency preparation after pnpm installation. Never
start a competing mobile build or use a simulator.

## Prerequisites

### For iOS Builds

**Required:**
- Xcode installed (from App Store)
- Xcode command line tools: `xcode-select --install`
- Apple Developer account (Team ID: 8DVJD3J343)
- Environment variables in `.env.local`:
  ```bash
  ASC_APP_ID=1234567890
  ASC_ISSUER_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
  ASC_KEY_ID=XXXXXXXXXX
  ASC_KEY_PATH=./AuthKey_XXXXXXXXXX.p8
  ```

**Signing Setup:**
1. Open `packages/mobile-app/ios/AglitMobile.xcworkspace` in Xcode
2. Select the AglitMobile target
3. Go to "Signing & Capabilities"
4. Ensure "Automatically manage signing" is checked
5. Select Team: 8DVJD3J343
6. Verify bundle identifier: `ai.aglit.mobile`

### For Android Builds

**Required:**
- Android SDK installed (`ANDROID_HOME` set)
- JDK 17 (version locked in `.java-version`)
- NDK 27.1 (installed via `sdkmanager`)

**JDK Setup:**

The project uses a `.java-version` lock file to ensure all developers use the same JDK version.
The build scripts (`start-expo.js`, `deploy-android.js`) automatically resolve the correct JDK
and set `JAVA_HOME` + `android/local.properties`. You just need to install JDK 17:

```bash
# Option 1: Homebrew (recommended)
brew install --cask temurin@17

# Option 2: Manual install
# Download from https://adoptium.net/temurin/releases/?version=17
# Place in ~/Library/Java/JavaVirtualMachines/
```

The scripts search in this order:
1. `/usr/libexec/java_home -v 17` (Homebrew / system installs)
2. `~/Library/Java/JavaVirtualMachines/jdk-17*` (manual installs)
3. `JAVA_HOME` env var (if it points to JDK 17)

**SDK Setup (macOS):**
```bash
# Install command-line tools
brew install --cask android-commandlinetools

# Install required SDK components
sdkmanager --sdk_root="$HOME/Library/Android/sdk" \
  "platforms;android-36" "build-tools;36.0.0" \
  "ndk;27.1.12297006" "cmdline-tools;latest"

# Add to ~/.zshrc:
export ANDROID_HOME=$HOME/Library/Android/sdk
export ANDROID_SDK_ROOT=$ANDROID_HOME
export PATH=$PATH:$ANDROID_HOME/emulator
export PATH=$PATH:$ANDROID_HOME/platform-tools
export PATH=$PATH:$ANDROID_HOME/cmdline-tools/latest/bin
```

**Release Signing:**
- A release keystore is auto-generated on first deploy at `android/app/release.keystore`
- Save the generated credentials in `.env.local` (printed during first deploy)
- Back up `release.keystore` securely - you cannot replace it once uploaded to Google Play

### For EAS Cloud Builds (Optional)

### 1. Expo Account Setup

```bash
# Login to Expo
npx eas login

# Get your Expo token for .env.local
npx eas whoami --show-token
```

Add the token to `.env.local`:
```bash
EXPO_TOKEN=your-expo-token-here
```

### 2. Apple Developer Setup

**Already configured:**
- Apple ID: `developers@aglit.ai`
- Team ID: `8DVJD3J343`
- App-specific password: set locally in `.env.local` (do not commit)

**Required: Create App in App Store Connect**

1. Go to https://appstoreconnect.apple.com
2. Sign in with `developers@aglit.ai`
3. Go to "My Apps" → Click "+"
4. Create new app:
   - Platform: iOS
   - Name: Aglit AI
   - Primary Language: English (U.S.)
   - Bundle ID: `ai.aglit.mobile` (already configured in app.json)
   - SKU: `aglit-ai-mobile`
5. Copy the **App ID** (numeric, like `1234567890`)
6. Add to `.env.local`:
   ```bash
   ASC_APP_ID=1234567890
   ```

### 3. Google Play Console Setup

**Required: Create App & Service Account**

#### Create App in Google Play Console

1. Go to https://play.google.com/console
2. Create a new app:
   - App name: Aglit AI
   - Default language: English (United States)
   - App or game: App
   - Free or paid: Free
   - Package name: `ai.aglit.mobile` (already configured)

#### Create Service Account

1. In Google Cloud Console: https://console.cloud.google.com
2. Use the existing project: `peak-tide-473203-f4` (Aglit AI)
3. Enable Google Play Android Developer API
4. Create Service Account:
   - Name: `eas-deploy`
   - Role: Service Account User
5. Create key (JSON format)
6. Download and save as `packages/mobile-app/google-play-key.json`

#### Grant Access in Play Console

1. Go to Play Console → Setup → API access
2. Link the service account from project `peak-tide-473203-f4`
3. Grant permissions:
   - View app information
   - Create and edit draft releases
   - Release to testing tracks

## Environment Configuration

Your `.env.local` should look like:

```bash
# Apple Developer Configuration (fallback only; ASC API key is preferred for upload/review)
# APPLE_ID=developers@aglit.ai
# APPLE_APP_SPECIFIC_PASSWORD=xxxx-xxxx-xxxx-xxxx
APPLE_TEAM_ID=8DVJD3J343
ASC_APP_ID=1234567890  # Get from App Store Connect
ASC_ISSUER_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
ASC_KEY_ID=XXXXXXXXXX
ASC_KEY_PATH=./AuthKey_XXXXXXXXXX.p8
IOS_TESTFLIGHT_GROUPS=all

# Google Play Configuration
GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH=./google-play-key.json
# Or use an already-configured gcloud service account:
# CLOUDSDK_CORE_ACCOUNT=allen@aglit.ai

# Android Release Keystore (auto-generated on first deploy if missing)
ANDROID_KEYSTORE_PASSWORD=your-keystore-password
ANDROID_KEY_ALIAS=aglit-ai
ANDROID_KEY_PASSWORD=your-key-password

# Google OAuth Clients
GOOGLE_WEB_CLIENT_ID=457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com
GOOGLE_IOS_CLIENT_ID=457287340016-jq2uocq663hbpssls1ni2teokkgbdkn3.apps.googleusercontent.com
GOOGLE_ANDROID_CLIENT_ID=457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com

# Preferred login-only OAuth clients. When omitted, login uses the configured platform clients
# above but continues to request only openid/email with offline access disabled.
GOOGLE_LOGIN_WEB_CLIENT_ID=your-login-only-web-client.apps.googleusercontent.com
GOOGLE_LOGIN_IOS_CLIENT_ID=your-login-only-ios-client.apps.googleusercontent.com
GOOGLE_LOGIN_ANDROID_CLIENT_ID=your-login-only-android-client.apps.googleusercontent.com

# The iOS release deploy maps these short login-only names to EXPO_PUBLIC_* before
# Metro creates the embedded production bundle. Keep the matching Public API
# GOOGLE_LOGIN_* audience variables aligned with the mobile release environment.

# Expo Account
EXPO_TOKEN=your-expo-token-here
```

## Deployment Commands

> [!NOTE]
> For stream-related releases, capture the optional physical iPhone and Android QA evidence
> described in
> [`docs/physical-mobile-stream-release-evidence.md`](../../docs/physical-mobile-stream-release-evidence.md)
> when release timing permits. Missing evidence does not block an emergency deployment.

### iOS Deployment (Local Xcode Build)

```bash
# Full deployment (build + upload to App Store + add to TestFlight groups)
pnpm run deploy:ios

# Full deployment + TestFlight + submit uploaded build for App Review
pnpm run deploy:ios:review

# Inspect pending App Store releases without changing them
pnpm run deploy:ios:cleanup -- --dry-run

# Cancel/delete only superseded review submissions and deletable editable versions
pnpm run deploy:ios:cleanup

# Submit for review with explicit release notes
IOS_WHATS_NEW_FILE=./release-notes.txt pnpm run deploy:ios:review

# Version bumps
pnpm run deploy:ios patch   # 0.1.0 → 0.1.1 (default)
pnpm run deploy:ios minor   # 0.1.0 → 0.2.0
pnpm run deploy:ios major   # 0.1.0 → 1.0.0

# Build only (skip App Store upload)
pnpm run deploy:ios -- --build-only

# Upload only (use existing IPA)
pnpm run deploy:ios -- --upload-only

# Skip default TestFlight group assignment
pnpm run deploy:ios -- --no-testflight

# Dry run (test without changes)
pnpm run deploy:ios -- --dry-run

# Submit App Store review with explicit release notes
IOS_WHATS_NEW_FILE=./release-notes.txt pnpm run deploy:ios:review
```

### Agentic App Store Connect Submission (Optional)

If you want Aglit to handle the App Store Connect web steps (selecting the latest build, updating
"What's New", and submitting for review), pass `--agentic-submit` to the iOS deploy script.

Requirements:

- Aglit desktop app is running locally (or set `AGLIT_API_URL` to a reachable server).
- You can sign into App Store Connect in a browser profile on that machine (2FA may require manual
  intervention).

Configuration (env vars):

- `AGLIT_API_URL` (optional): default is `http://127.0.0.1:${SERVER_PORT:-49217}`
- `AGLIT_DEPLOY_EMPLOYEE_ID` (optional): executor agent for tool calls (default `root-agent`)
- `AGLIT_DEPLOY_TARGET_EMPLOYEE_ID` (optional): agent that the new chat runs as (defaults to executor)
- `IOS_WHATS_NEW` or `IOS_WHATS_NEW_FILE`: release notes text for the "What's New" field
- `AGLIT_AGENTIC_SUBMIT_TIMEOUT_MS` (optional): how long to wait for confirmation (default 30 minutes)
- `AGLIT_AGENTIC_SUBMIT_POLL_MS` (optional): polling interval for status checks (default 15 seconds)

`--agentic-submit` fails the deploy unless the agent replies with the exact line:

`App has been submitted`

### Android Deployment (Local Gradle Build)

```bash
# Full deployment (build AAB locally + upload to Google Play)
pnpm run deploy:android

# Full deployment + send Google Play production changes for review
pnpm run deploy:android:review

# Version bumps
pnpm run deploy:android patch   # 0.1.0 → 0.1.1 (default)
pnpm run deploy:android minor   # 0.1.0 → 0.2.0
pnpm run deploy:android major   # 0.1.0 → 1.0.0

# Build only (skip Google Play upload)
pnpm run deploy:android -- --build-only

# Build APK instead of AAB (for direct install/testing)
pnpm run deploy:android -- --apk

# Use EAS cloud build instead of local Gradle
pnpm run deploy:android -- --eas

# Submit latest build without rebuilding
pnpm run deploy:android -- --submit-only

# Submit latest build and send changes for review
pnpm run deploy:android -- --submit-only --send-for-review

# Use a non-production review track if needed
pnpm run deploy:android:review -- --track internal

# Dry run (test without changes)
pnpm run deploy:android -- --dry-run
```

### Deploy Both Platforms

```bash
# iOS (local Xcode) + Android (local Gradle)
pnpm run deploy

# iOS + Android and submit both for review (macOS only, Android production track)
pnpm run deploy:review

# With version bumps
pnpm run deploy minor
pnpm run deploy major
```

### Advanced Options

```bash
# Build only (no store upload)
pnpm run deploy:ios -- --build-only
pnpm run deploy:android -- --build-only

# Upload only (use existing build)
pnpm run deploy:ios -- --upload-only
pnpm run deploy:android -- --submit-only

# Dry run (test without changes)
pnpm run deploy:ios -- --dry-run
pnpm run deploy:android -- --dry-run
```

## Deployment Process

### iOS Deployment (`pnpm run deploy:ios`)

**Method**: Local Xcode build

1. **Bump Version**: Update version in `package.json` and `app.json`
2. **Clean Build**: Clean previous Xcode builds
3. **Create Archive**: Build iOS archive with Xcode (~5-10 minutes)
4. **Export IPA**: Export IPA for App Store distribution
5. **Upload**: Upload to App Store Connect using `altool` with the ASC API key
6. **TestFlight**: Add the processed build to configured TestFlight groups
7. **Git Tag**: Create and push git tag `mobile-ios-v{version}`

`pnpm run deploy:ios` adds each uploaded build to TestFlight by default. Set
`IOS_TESTFLIGHT_GROUPS` to comma-separated TestFlight group names or IDs, or `all` to target every
group. Pass `--no-testflight` or set `IOS_SUBMIT_TESTFLIGHT=0` to skip group assignment.

Use `pnpm run deploy:ios:review` to also submit the processed build for App Review via the App Store
Connect API. If any configured TestFlight group is external, the deploy submits the build for
TestFlight beta review as well. Before creating a new review submission, the script reconciles
pending releases for the target version: it preserves the target submission and approved/live
versions, resumes an interrupted target submission when possible, and cancels or deletes only
superseded pending submissions and editable App Store versions.
`pnpm run deploy:ios:cleanup -- --dry-run` performs a read-only inspection; omit `--dry-run` to apply
that same scoped cleanup.
This requires `ASC_APP_ID`, `ASC_ISSUER_ID`, `ASC_KEY_ID`, and `ASC_KEY_PATH` in the environment or
`packages/mobile-app/.env.local`.

**Benefits:**
- ⚡ Faster (no cloud queue wait)
- 🆓 Unlimited builds
- 🔧 Full control over build process
- 💻 Works offline (except upload)

### Android Deployment (`pnpm run deploy:android`)

**Method**: Local Gradle build (default) or EAS cloud build (with `--eas`)

1. **Bump Version**: Update version in `package.json`, `app.json`, and `build.gradle`
2. **Increment Version Code**: Auto-increment `versionCode` in `build.gradle`
3. **Generate Keystore**: Auto-generate release keystore if missing (first deploy only)
4. **Clean Build**: Clean previous Gradle builds
5. **Build AAB**: Build release AAB with `./gradlew bundleRelease`
6. **Submit**: Upload to Google Play Console (internal track by default)
7. **Git Tag**: Create and push git tag `mobile-android-v{version}`

Use `pnpm run deploy:android:review` to upload to the production track and commit the Play edit
without `changesNotSentForReview=true`, which sends the release changes for Google review. Pass
`--track internal`, `--track alpha`, or `--track beta` to target another track.

**Benefits (local build):**
- Unlimited builds (no EAS quota)
- Faster (no cloud queue wait)
- Full control over build process
- Works offline (except upload)

**EAS cloud fallback** (`--eas`):
- No local Android SDK needed
- Consistent build environment

### Both Platforms (`pnpm run deploy`)

Runs both iOS (local Xcode) + Android (local Gradle) deployments sequentially.

## Monitoring Builds

```bash
# Check build status
npx eas build:list

# View specific build
npx eas build:view <build-id>

# Check submission status
npx eas submission:list
```

## Store Review Process

### iOS (App Store Connect)

After submission:
1. Go to https://appstoreconnect.apple.com
2. Select your app
3. Build appears in TestFlight
4. Submit for App Store review
5. Review takes 1-3 days

### Android (Google Play Console)

After submission:
1. Go to https://play.google.com/console
2. Select your app
3. Build appears in Internal Testing
4. Promote to Production when ready
5. Review takes 1-3 days

## Build Methods

| Feature | iOS (`deploy:ios`) | Android (`deploy:android`) | Android (`--eas`) |
|---------|-------------------|---------------------------|-------------------|
| **Build Method** | Local Xcode | Local Gradle | EAS Cloud |
| **Cost** | Free (unlimited) | Free (unlimited) | 15 builds/month free |
| **Setup Required** | Xcode installed | Android SDK + JDK | EAS account |
| **Works Offline** | Yes (except upload) | Yes (except upload) | No |

## Troubleshooting

### iOS Build Issues

**"xcodebuild not found"**
```bash
# Install Xcode command line tools
xcode-select --install
```

**"No signing identity found"**
1. Open Xcode
2. Preferences → Accounts → Add Apple ID
3. Download certificates for Team 8DVJD3J343
4. Try build again

**"Upload failed: Invalid credentials"**
- Verify `ASC_ISSUER_ID`, `ASC_KEY_ID`, and `ASC_KEY_PATH` in `.env.local`
- Confirm the `.p8` filename is `AuthKey_<ASC_KEY_ID>.p8`
- Fallback only: verify `APPLE_ID` and `APPLE_APP_SPECIFIC_PASSWORD`

**"Build succeeded but IPA too large"**
- Check for unnecessary assets in `assets/` folder
- Remove unused dependencies from `package.json`

### Android Local Build Issues

**"ANDROID_HOME not set"**
```bash
# Add to ~/.zshrc:
export ANDROID_HOME=$HOME/Library/Android/sdk
export ANDROID_SDK_ROOT=$ANDROID_HOME
```

**"SDK not found" or missing platform/build-tools**
```bash
# Install required SDK components:
sdkmanager --sdk_root="$ANDROID_HOME" \
  "platforms;android-36" "build-tools;36.0.0" "ndk;27.1.12297006"
```

**"Gradle wrapper not found"**
```bash
# Regenerate Android project:
npx expo prebuild --platform android
```

**"Keystore was tampered with, or password was incorrect"**
- Check ANDROID_KEYSTORE_PASSWORD in `.env.local` matches the keystore
- If lost, delete `android/app/release.keystore` and redeploy (generates new one)
- Note: a new keystore means you cannot update existing Play Store app

### EAS Build Issues (cloud fallback)

```bash
# Clear EAS cache
npx eas build:configure

# Check build logs
npx eas build:list
npx eas build:view <build-id>
```

### Submission Fails

**iOS:**
- Verify ASC_APP_ID in .env.local
- Check App Store Connect for app status
- Ensure bundle ID matches: `ai.aglit.mobile`

**Android:**
- Verify google-play-key.json exists
- Check service account permissions
- Ensure package name matches: `ai.aglit.mobile`

### Version Conflicts

```bash
# Check current version
cat package.json | grep version
cat app.json | grep version

# Manual version sync if needed
# Edit package.json and app.json to match
```

## Security Notes

- ✅ `.env.local` is in `.gitignore`
- ✅ `google-play-key.json` is in `.gitignore`
- ✅ Keystores and certificates are ignored
- ⚠️ Never commit credentials to git
- ⚠️ Rotate service account keys periodically

## Initial Setup Checklist

### iOS
- [ ] Install Xcode and command line tools
- [ ] Set up signing in Xcode (Team 8DVJD3J343)
- [ ] Create app in App Store Connect
- [ ] Get App Store Connect App ID (ASC_APP_ID)
- [ ] Add Apple credentials to `.env.local`
- [ ] Create an App Store Connect API key with App Manager access
- [ ] Add `ASC_ISSUER_ID`, `ASC_KEY_ID`, and `ASC_KEY_PATH` to `.env.local`

### Android
- [ ] Install JDK 17: `brew install --cask temurin@17` (version locked in `.java-version`)
- [ ] Install Android SDK: `brew install --cask android-commandlinetools`
- [ ] Install SDK components: `sdkmanager "platforms;android-36" "build-tools;36.0.0" "ndk;27.1.12297006"`
- [ ] Set `ANDROID_HOME` in `~/.zshrc`
- [ ] Create app in Google Play Console
- [ ] Create Google Cloud service account for Play Store uploads
- [ ] Download `google-play-key.json` to `packages/mobile-app/`
- [ ] Grant service account access in Play Console
- [ ] Grant service account permission to create/edit releases and send changes for review

### Common
- [ ] Fill in all values in `.env.local` (copy from `.env.local.example`)
- [ ] Test iOS deploy: `pnpm run deploy:ios -- --dry-run`
- [ ] Test Android deploy: `pnpm run deploy:android -- --dry-run`
- [ ] (Optional) Create Expo account for EAS cloud builds: `npx eas login`

## Resources

- [EAS Build Documentation](https://docs.expo.dev/build/introduction/)
- [EAS Submit Documentation](https://docs.expo.dev/submit/introduction/)
- [App Store Connect](https://appstoreconnect.apple.com)
- [Google Play Console](https://play.google.com/console)
