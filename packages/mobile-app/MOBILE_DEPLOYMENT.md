# Mobile App Deployment Guide

## Overview

- **iOS** - Builds locally with Xcode (unlimited, no EAS quota)
- **Android** - Builds with EAS cloud (15 builds/month free)

## Quick Start

```bash
cd packages/mobile-app

# Deploy iOS (builds locally with Xcode)
pnpm run deploy:ios

# Deploy Android (uses EAS cloud)
pnpm run deploy:android

# Deploy both platforms
pnpm run deploy

# Version bumps (works with any command above)
pnpm run deploy:ios minor   # 0.1.0 → 0.2.0
pnpm run deploy:ios major   # 0.1.0 → 1.0.0
```

## Prerequisites

### For iOS Builds

**Required:**
- Xcode installed (from App Store)
- Xcode command line tools: `xcode-select --install`
- Apple Developer account (Team ID: 8DVJD3J343)
- Environment variables in `.env.local`:
  ```bash
  APPLE_ID=developers@aglit.ai
  APPLE_APP_SPECIFIC_PASSWORD=xxxx-xxxx-xxxx-xxxx
  ```

**Signing Setup:**
1. Open `packages/mobile-app/ios/AglitMobile.xcworkspace` in Xcode
2. Select the AglitMobile target
3. Go to "Signing & Capabilities"
4. Ensure "Automatically manage signing" is checked
5. Select Team: 8DVJD3J343
6. Verify bundle identifier: `ai.aglit.mobile`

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
- App-specific password: `xxxx-xxxx-xxxx-xxxx`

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
2. Create a new project: "Aglit AI Mobile"
3. Enable Google Play Android Developer API
4. Create Service Account:
   - Name: `eas-deploy`
   - Role: Service Account User
5. Create key (JSON format)
6. Download and save as `packages/mobile-app/google-play-key.json`

#### Grant Access in Play Console

1. Go to Play Console → Setup → API access
2. Link the service account
3. Grant permissions:
   - View app information
   - Create and edit draft releases
   - Release to testing tracks

## Environment Configuration

Your `.env.local` should look like:

```bash
# Apple Developer Configuration
APPLE_ID=developers@aglit.ai
APPLE_APP_SPECIFIC_PASSWORD=xxxx-xxxx-xxxx-xxxx
APPLE_TEAM_ID=8DVJD3J343
ASC_APP_ID=1234567890  # Get from App Store Connect

# Google Play Configuration
GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH=./google-play-key.json

# Google OAuth Clients
GOOGLE_WEB_CLIENT_ID=457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com
GOOGLE_IOS_CLIENT_ID=457287340016-jq2uocq663hbpssls1ni2teokkgbdkn3.apps.googleusercontent.com
GOOGLE_ANDROID_CLIENT_ID=457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com

# Expo Account
EXPO_TOKEN=your-expo-token-here
```

## Deployment Commands

### iOS Deployment (Local Xcode Build)

```bash
# Full deployment (build + upload to App Store)
pnpm run deploy:ios

# Version bumps
pnpm run deploy:ios patch   # 0.1.0 → 0.1.1 (default)
pnpm run deploy:ios minor   # 0.1.0 → 0.2.0
pnpm run deploy:ios major   # 0.1.0 → 1.0.0

# Build only (skip App Store upload)
pnpm run deploy:ios -- --build-only

# Upload only (use existing IPA)
pnpm run deploy:ios -- --upload-only

# Dry run (test without changes)
pnpm run deploy:ios -- --dry-run

# Upload + start an agentic chat to finish App Store Connect steps (default)
IOS_WHATS_NEW_FILE=./release-notes.txt pnpm run deploy:ios

# Skip agentic submission if you want to handle App Store Connect manually
pnpm run deploy:ios -- --no-agentic-submit
```

### Agentic App Store Connect Submission (Optional)

If you want Aglit to handle the App Store Connect web steps (selecting the latest build, updating
"What's New", and submitting for review), pass `--agentic-submit` to the iOS deploy script.

Requirements:

- Aglit desktop app is running locally (or set `AGLIT_API_URL` to a reachable server).
- You can sign into App Store Connect in a browser profile on that machine (2FA may require manual
  intervention).

Configuration (env vars):

- `AGLIT_API_URL` (optional): default is `http://127.0.0.1:${SERVER_PORT:-49117}`
- `AGLIT_DEPLOY_AGENT_ID` (optional): executor agent for tool calls (default `root-agent`)
- `AGLIT_DEPLOY_TARGET_AGENT_ID` (optional): agent that the new chat runs as (defaults to executor)
- `IOS_WHATS_NEW` or `IOS_WHATS_NEW_FILE`: release notes text for the "What's New" field
- `AGLIT_AGENTIC_SUBMIT_TIMEOUT_MS` (optional): how long to wait for confirmation (default 30 minutes)
- `AGLIT_AGENTIC_SUBMIT_POLL_MS` (optional): polling interval for status checks (default 15 seconds)

`--agentic-submit` fails the deploy unless the agent replies with the exact line:

`App has been submitted`

### Android Deployment (EAS Cloud Build)

```bash
# Full deployment (build + upload to Google Play)
pnpm run deploy:android

# Version bumps
pnpm run deploy:android patch
pnpm run deploy:android minor
pnpm run deploy:android major
```

### Deploy Both Platforms

```bash
# iOS (local) + Android (EAS cloud)
pnpm run deploy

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

# Dry run (test without changes)
pnpm run deploy:ios -- --dry-run
```

## Deployment Process

### iOS Deployment (`pnpm run deploy:ios`)

**Method**: Local Xcode build

1. **Bump Version**: Update version in `package.json` and `app.json`
2. **Clean Build**: Clean previous Xcode builds
3. **Create Archive**: Build iOS archive with Xcode (~5-10 minutes)
4. **Export IPA**: Export IPA for App Store distribution
5. **Upload**: Upload to App Store Connect using `altool`
6. **Git Tag**: Create and push git tag `mobile-ios-v{version}`

**Benefits:**
- ⚡ Faster (no cloud queue wait)
- 🆓 Unlimited builds
- 🔧 Full control over build process
- 💻 Works offline (except upload)

### Android Deployment (`pnpm run deploy:android`)

**Method**: EAS cloud build (15 builds/month free)

1. **Bump Version**: Update version in `package.json` and `app.json`
2. **Build Android**: Submit build to EAS (~10-20 minutes)
3. **Submit**: Upload to Google Play Console (Internal Testing)
4. **Git Tag**: Create and push git tag `mobile-v{version}`

**Benefits:**
- 🤖 No local Android SDK setup needed
- ☁️ Consistent build environment
- 🔄 Automated dependency management

### Both Platforms (`pnpm run deploy`)

Runs both iOS (local) + Android (EAS) deployments sequentially.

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

| Feature | iOS (`deploy:ios`) | Android (`deploy:android`) |
|---------|-------------------|---------------------------|
| **Build Method** | Local Xcode | EAS Cloud |
| **Cost** | Free (unlimited) | 15 builds/month free |
| **Speed** | ~5-10 min | ~10-20 min |
| **Setup Required** | Xcode installed | EAS account |
| **Works Offline** | ✅ (except upload) | ❌ |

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
- Verify `APPLE_ID` and `APPLE_APP_SPECIFIC_PASSWORD` in `.env.local`
- Get new app-specific password from https://appleid.apple.com

**"Build succeeded but IPA too large"**
- Check for unnecessary assets in `assets/` folder
- Remove unused dependencies from `package.json`

### EAS Build Issues

### Build Fails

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

- [ ] Create Expo account and login: `npx eas login`
- [ ] Get Expo token: `npx eas whoami --show-token`
- [ ] Create app in App Store Connect
- [ ] Get App Store Connect App ID (ASC_APP_ID)
- [ ] Create app in Google Play Console
- [ ] Create Google Cloud service account
- [ ] Download google-play-key.json
- [ ] Grant service account access in Play Console
- [ ] Fill in all values in `.env.local`
- [ ] Test build: `pnpm run build:ios` or `pnpm run build:android`
- [ ] Test deploy: `pnpm run deploy:ios -- --dry-run`

## Resources

- [EAS Build Documentation](https://docs.expo.dev/build/introduction/)
- [EAS Submit Documentation](https://docs.expo.dev/submit/introduction/)
- [App Store Connect](https://appstoreconnect.apple.com)
- [Google Play Console](https://play.google.com/console)
