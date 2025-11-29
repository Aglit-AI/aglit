# Apple Certificate Setup for Distribution

## Current Issue

You have an **Apple Development** certificate, but for notarization and distribution, you need a **Developer ID Application** certificate.

**Current certificate:**
```
Apple Development: allen@aglit.ai (X77UU8KR98)
```

**What you need:**
```
Developer ID Application: Aglit AI (8DVJD3J343)
```

## Steps to Create Developer ID Application Certificate

### 1. Go to Apple Developer Portal

Visit: https://developer.apple.com/account/resources/certificates/list

### 2. Create New Certificate

1. Click the **"+"** button to create a new certificate
2. Select **"Developer ID Application"**
   - This is under "Software" section
   - NOT "Developer ID Installer" (that's for .pkg files)
3. Click "Continue"

### 3. Create Certificate Signing Request (CSR)

On your Mac:

1. Open **Keychain Access** (Applications → Utilities → Keychain Access)
2. Menu: **Keychain Access** → **Certificate Assistant** → **Request a Certificate from a Certificate Authority**
3. Fill in:
   - **User Email Address**: developers@aglit.ai
   - **Common Name**: Aglit AI
   - **CA Email Address**: Leave empty
   - **Request is**: Save to disk
4. Click "Continue"
5. Save the file (e.g., `CertificateSigningRequest.certSigningRequest`)

### 4. Upload CSR to Apple

Back in the Developer Portal:

1. Upload the `.certSigningRequest` file you just created
2. Click "Continue"
3. Click "Download" to get your certificate file (`.cer`)

### 5. Install Certificate

1. Double-click the downloaded `.cer` file
2. It will open Keychain Access and install automatically
3. The certificate should appear in your "login" keychain

### 6. Verify Installation

In Terminal, run:

```bash
security find-identity -v -p codesigning
```

You should now see **two** certificates:
```
1) ...HASH... "Apple Development: allen@aglit.ai (X77UU8KR98)"
2) ...HASH... "Developer ID Application: Aglit AI (8DVJD3J343)"
```

### 7. Update .env.development (Optional)

You can specify which certificate to use by adding to `.env.development`:

```bash
# Explicitly use Developer ID Application certificate
CSC_NAME="Developer ID Application: Aglit AI (8DVJD3J343)"
```

## After Certificate is Installed

Once you have the Developer ID Application certificate:

```bash
pnpm run deploy:local
```

The build will now:
- ✅ Sign with Developer ID Application certificate
- ✅ Pass notarization
- ✅ Be distributable to users

## Temporary Workaround (Development Only)

If you want to test the build locally without notarization:

1. The app will be signed with your Development certificate
2. It won't be notarized
3. On first launch, users need to:
   - Right-click the app
   - Select "Open"
   - Click "Open" in the dialog
   - Or disable Gatekeeper: `sudo spctl --master-disable`

**This is NOT suitable for distribution to users!**

## Troubleshooting

### Certificate Not Showing Up

```bash
# List all certificates
security find-identity -v

# Check keychain
open -a "Keychain Access"
```

Look in **login** keychain under **My Certificates**

### Wrong Certificate Being Used

Add to `.env.development`:

```bash
CSC_NAME="Developer ID Application: Aglit AI (8DVJD3J343)"
```

### Certificate Expired

Developer ID Application certificates are valid for 5 years. If expired:
1. Revoke the old certificate in Apple Developer Portal
2. Create a new one following the steps above

## Resources

- [Apple Developer Portal - Certificates](https://developer.apple.com/account/resources/certificates/list)
- [Create a Developer ID Certificate](https://developer.apple.com/help/account/create-certificates/create-developer-id-certificates)
- [Notarizing macOS Software](https://developer.apple.com/documentation/security/notarizing_macos_software_before_distribution)
