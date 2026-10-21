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

# Windows Code Signing with GCP Cloud KMS (Recommended)

This approach uses Google Cloud KMS with a Cloud HSM key for secure code signing.
The private key never leaves Google's HSM, meeting EV certificate requirements.

## Prerequisites

1. **GCP Project** with Cloud KMS API enabled
2. **Cloud HSM asymmetric signing key** (EC_SIGN_P256_SHA256 or RSA_SIGN_PKCS1_2048_SHA256)
3. **CA-issued code signing certificate** (OV or EV from DigiCert, Sectigo, etc.)
4. **Windows SDK** (for signtool.exe)
5. **Google Cloud KMS CNG Provider** installed

## Step 1: Create a Cloud HSM Key

```bash
# Create a key ring (if you don't have one)
gcloud kms keyrings create code-signing \
  --location=us-central1 \
  --project=YOUR_PROJECT_ID

# Create an HSM-backed asymmetric signing key
gcloud kms keys create windows-signing \
  --keyring=code-signing \
  --location=us-central1 \
  --purpose=asymmetric-signing \
  --default-algorithm=ec-sign-p256-sha256 \
  --protection-level=hsm \
  --project=YOUR_PROJECT_ID
```

## Step 2: Generate a CSR for Your CA

Use the Cloud KMS PKCS#11 library to generate a CSR:

```bash
# Install the PKCS#11 library
# Download from: https://cloud.google.com/kms/docs/reference/pkcs11-library

# Generate CSR (Linux/macOS - use Cloud Shell if on Windows)
PKCS11_MODULE_PATH=/path/to/libkmsp11.so
openssl req -new -subj "/CN=Aglit AI, Inc./O=Aglit AI, Inc." \
  -sha256 -engine pkcs11 -keyform engine \
  -key "pkcs11:object=windows-signing;token=projects/YOUR_PROJECT_ID/locations/us-central1/keyRings/code-signing" \
  -out aglit-code-signing.csr
```

Submit this CSR to your certificate authority (DigiCert, Sectigo, etc.)
to get your code signing certificate.

## Step 3: Install Google Cloud KMS CNG Provider

Download and install the CNG provider MSI from Google:
https://cloud.google.com/kms/docs/reference/cng-signtool

```powershell
# Run the installer (requires admin)
msiexec /i GoogleCloudKMSCNGProvider.msi
```

## Step 4: Install Windows SDK

Download from: https://developer.microsoft.com/en-us/windows/downloads/windows-sdk/

Make sure "Windows SDK Signing Tools for Desktop Apps" is selected during install.

## Step 5: Authenticate with GCP

```powershell
# Login with your GCP account
gcloud auth application-default login

# Or set a service account key (for CI/CD)
$env:GOOGLE_APPLICATION_CREDENTIALS = "C:\path\to\service-account-key.json"
```

## Step 6: Configure Environment Variables

Add to your `.env.development` or `.env.production`:

```bash
# Full path to your Cloud KMS key version
GCP_KMS_KEY_URI=projects/YOUR_PROJECT_ID/locations/us-central1/keyRings/code-signing/cryptoKeys/windows-signing/cryptoKeyVersions/1

# Path to your CA-issued certificate
GCP_SIGNING_CERT_PATH=C:\path\to\aglit-code-signing.cer

# Optional: custom SignTool path
# SIGNTOOL_PATH=C:\Program Files (x86)\Windows Kits\10\bin\10.0.22621.0\x64\signtool.exe

# Optional: custom timestamp server (defaults to DigiCert)
# TIMESTAMP_SERVER=http://timestamp.digicert.com
```

## Step 7: Build & Sign

```bash
pnpm --filter @aglit-ai/desktop-app run package
```

The build will automatically use GCP Cloud KMS for signing when
`GCP_KMS_KEY_URI` and `GCP_SIGNING_CERT_PATH` are set.

## Troubleshooting

### "Google Cloud KMS Provider" not found

Make sure the CNG provider MSI is installed and restart your terminal.

### Authentication errors

```powershell
# Re-authenticate
gcloud auth application-default login

# Check current auth
gcloud auth application-default print-access-token
```

### Permission denied

Ensure your GCP account has these permissions:
- `cloudkms.cryptoKeyVersions.useToSign`
- `cloudkms.cryptoKeyVersions.viewPublicKey`

### SignTool not found

Install Windows SDK or set `SIGNTOOL_PATH` to the correct location.

---

# Windows Code Signing (Local Certificate Store)

Use this method if you have a certificate in the local Windows certificate store.
EV certs on hardware tokens must use the machine where the token is present.

## Required Environment Variables

Set one of the following in your `.env.development` or `.env.production`:

```bash
# Prefer subject name (matches cert Subject in Windows cert store)
WIN_CERT_SUBJECT="Aglit AI, Inc."

# Or use SHA1 thumbprint if multiple certs match
WIN_CERT_SHA1="0123ABCD4567EF890123ABCD4567EF890123ABCD"
```

## Finding the Subject / Thumbprint

Run in PowerShell:

```powershell
Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
  Select-Object Subject, Thumbprint

# If the cert is installed machine-wide:
Get-ChildItem Cert:\LocalMachine\My -CodeSigningCert |
  Select-Object Subject, Thumbprint
```

## Build & Sign

```bash
pnpm --filter @aglit-ai/desktop-app run package
```
