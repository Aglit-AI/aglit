# macOS Code Signing Setup Guide

## Prerequisites

You have a valid Apple Developer certificate installed:
- **Certificate**: Apple Development: allen@aglit.ai (X77UU8KR98)
- **Apple ID**: developers@aglit.ai

## Required Environment Variables

To enable code signing and notarization, set these environment variables:

```bash
# Required for code signing
export APPLE_ID="developers@aglit.ai"
export APPLE_APP_SPECIFIC_PASSWORD="your-app-specific-password"
export APPLE_TEAM_ID="your-team-id"

# Optional: Specify certificate identity explicitly
export CSC_NAME="Apple Development: allen@aglit.ai (X77UU8KR98)"
```

### Finding Your Team ID

1. Visit https://developer.apple.com/account
2. Sign in with developers@aglit.ai
3. Go to "Membership Details"
4. Your Team ID is listed there (usually a 10-character alphanumeric string)

### Generating an App-Specific Password

1. Visit https://appleid.apple.com
2. Sign in with developers@aglit.ai
3. Go to "Security" → "App-Specific Passwords"
4. Click "Generate an App-Specific Password"
5. Label it "Aglit AI Code Signing"
6. Save the generated password

## Setup Steps

### 1. Create `.env.development` file

Create a `.env.development` file in the `packages/desktop-app` directory:

```bash
# Apple Developer Configuration
APPLE_ID=developers@aglit.ai
APPLE_APP_SPECIFIC_PASSWORD=xxxx-xxxx-xxxx-xxxx
APPLE_TEAM_ID=XXXXXXXXXX

# Optional: Explicit certificate identity
CSC_NAME=Apple Development: allen@aglit.ai (X77UU8KR98)
```

### 2. Add to `.gitignore`

The `.env.development` file should already be in `.gitignore`, but verify:

```bash
echo ".env.development" >> .gitignore
```

### 3. Test Code Signing

Build the app to test code signing:

```bash
pnpm run package
```

The build process will:
1. Sign the app with your certificate
2. Enable hardened runtime
3. Notarize the app with Apple
4. Create a signed DMG

## Troubleshooting

### Certificate Issues

If you get certificate errors:

```bash
# List all signing identities
security find-identity -v -p codesigning

# Import certificate if needed
security import /path/to/certificate.p12 -P password
```

### Notarization Issues

If notarization fails:

```bash
# Check notarization history
xcrun altool --notarization-history 0 -u developers@aglit.ai -p @env:APPLE_APP_SPECIFIC_PASSWORD

# Check specific notarization
xcrun altool --notarization-info <request-uuid> -u developers@aglit.ai -p @env:APPLE_APP_SPECIFIC_PASSWORD
```

### Testing Signed App

After building, test that the app isn't blocked:

```bash
# Check if app is signed
codesign -dv --verbose=4 ../../release/mac-arm64/Aglit\ AI.app

# Check if app is notarized
spctl -a -vv -t install ../../release/mac-arm64/Aglit\ AI.app
```

## Release signing

The original native Pipeline builder uses its protected signing configuration.
Package `pnpm run build` and `pnpm run deploy` commands own signing and publication;
keep credentials on that builder and preserve its existing signing prerequisites.

## Important Files

- `entitlements.mac.plist` - Main app entitlements
- `entitlements.mac.inherit.plist` - Child process entitlements
- `package.json` - Build configuration with code signing settings

## Security Notes

- Never commit `.env.development` or `.env.production` to git
- Store app-specific password securely
- Rotate app-specific passwords periodically
- For production builds, use a Distribution certificate instead of Development

---

# Windows Code Signing with the Local Certificate Store

Windows signing uses an existing code signing certificate and its private key in
the native Windows builder's certificate store. Install the Windows SDK for
`signtool.exe`, and configure `WIN_CERT_SHA1` or `WIN_CERT_SUBJECT` for Desktop.
The Host controller requires the certificate thumbprint to match its reviewed
publisher pin. Keep the existing private key on its authorized Windows builder.

Signed releases still require a valid signer and native Authenticode admission.
A missing certificate or private key remains a build blocker; do not enable an
unsigned release policy to bypass it.
