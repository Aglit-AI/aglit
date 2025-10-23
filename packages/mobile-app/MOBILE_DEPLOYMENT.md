# Mobile App Deployment Guide

## Overview

The mobile app uses Expo Application Services (EAS) for building and deploying to iOS App Store and Google Play Store.

## Quick Start

```bash
cd packages/mobile-app

# Deploy patch version to both iOS and Android
npm run deploy:local

# Deploy with version bump
npm run deploy:local minor
npm run deploy:local major

# Deploy to specific platform
npm run deploy:local:ios
npm run deploy:local:android
```

## Prerequisites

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

# Expo Account
EXPO_TOKEN=your-expo-token-here
```

## Deployment Commands

### Full Deployment (Build + Submit)

```bash
# Deploy patch version to both platforms
npm run deploy:local

# Deploy minor/major version
npm run deploy:local minor
npm run deploy:local major
```

### Platform-Specific Deployment

```bash
# iOS only
npm run deploy:local:ios

# Android only
npm run deploy:local:android
```

### Build Only (No Store Submission)

```bash
# Build both platforms
npm run deploy:local -- --build-only

# Build specific platform
npm run build:ios
npm run build:android
```

### Submit Only (Use Latest Build)

```bash
# Submit latest builds to both stores
npm run deploy:local -- --submit-only

# Submit to specific store
npm run submit:ios
npm run submit:android
```

### Test Run

```bash
# Dry run to see what would happen
npm run deploy:local -- --dry-run
```

## Deployment Process

When you run `npm run deploy:local`, it will:

1. **Bump Version**: Update version in `package.json` and `app.json`
2. **Build iOS**: Submit iOS build to EAS (takes ~15-30 minutes)
3. **Build Android**: Submit Android build to EAS (takes ~10-20 minutes)
4. **Submit iOS**: Upload to TestFlight / App Store Connect
5. **Submit Android**: Upload to Google Play Console (Internal Testing)
6. **Git Tag**: Create and push git tag `mobile-v{version}`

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

## Troubleshooting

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
- [ ] Test build: `npm run build:ios` or `npm run build:android`
- [ ] Test full deploy: `npm run deploy:local -- --dry-run`

## Resources

- [EAS Build Documentation](https://docs.expo.dev/build/introduction/)
- [EAS Submit Documentation](https://docs.expo.dev/submit/introduction/)
- [App Store Connect](https://appstoreconnect.apple.com)
- [Google Play Console](https://play.google.com/console)
