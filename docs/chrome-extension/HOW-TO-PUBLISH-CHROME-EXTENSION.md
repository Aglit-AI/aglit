# How to Publish to Chrome Web Store

## Quick Answer

You have **2 options**:

### Option 1: Manual Upload (Easiest - 5 minutes)

1. **Go to Chrome Web Store Developer Dashboard**
   ```
   https://chrome.google.com/webstore/devconsole
   ```

2. **Sign in with:** `allen@aglit.ai`

3. **Pay one-time fee:** $5 (if not already paid)

4. **Click "New Item"**

5. **Upload ZIP file:**
   ```
   packages/aglit-ai-chrome-extension-v1.2.5.zip
   ```

6. **Fill in the form** (copy from below)

7. **Submit for review** (1-3 days approval time)

---

### Option 2: Automated Deployment (After first upload)

```bash
# One-time setup
./scripts/deploy/setup-chrome-webstore-api.sh

# Deploy updates
./scripts/deploy/deploy-chrome-extension.sh
```

**Note:** First upload MUST be manual. Automation only works for updates.

---

## Detailed Manual Upload Instructions

### Step 1: Access Dashboard

1. Open: https://chrome.google.com/webstore/devconsole
2. Sign in: **allen@aglit.ai**
3. If prompted, pay $5 one-time developer fee

### Step 2: Upload Package

1. Click **"New Item"** button
2. Click **"Choose file"**
3. Select: `packages/aglit-ai-chrome-extension-v1.2.5.zip`
4. Click **"Upload"**
5. Wait for validation (~10 seconds)

### Step 3: Fill Store Listing

Copy and paste these values:

#### Product Details

**Primary category:** Developer Tools

**Language:** English (United States)

#### Store Listing Tab

**Extension name:**
```
Aglit AI
```

**Summary:** (132 characters max)
```
AI-powered browser automation bridge for Aglit AI desktop app
```

**Description:**
```
Aglit AI Chrome Extension enables seamless browser automation when using the Aglit AI desktop application.

KEY FEATURES:
• Execute JavaScript in web pages via AI agents
• Capture page content and metadata
• Network request/response monitoring
• Console log capture for debugging
• Chrome DevTools Protocol integration

HOW IT WORKS:
This extension acts as a bridge between the Aglit AI desktop app and Chrome browser, enabling AI agents to interact with web pages more efficiently than traditional AppleScript automation.

REQUIREMENTS:
• Aglit AI desktop app (download at agli.ai)
• macOS 10.15+ or Windows 10+
• Chrome browser

PRIVACY & SECURITY:
• All data stays local - no cloud processing
• Extension only communicates with local desktop app
• HMAC authentication prevents unauthorized access
• Open source - view code at github.com/aglit-ai

PERMISSIONS EXPLAINED:
• tabs/activeTab - Access current tab information
• scripting - Execute JavaScript (core functionality)
• debugger - Chrome DevTools Protocol access
• nativeMessaging - Communicate with desktop app
• <all_urls> - Work with any website

Get started at agli.ai
```

**Category:** Developer Tools

#### Screenshots (Required - at least 1)

You need to create at least 1 screenshot (1280x800 or 640x400).

**Easy way:**
1. Open Chrome with extension loaded
2. Click extension icon to show popup
3. Take screenshot (Cmd+Shift+4 on Mac)
4. Upload the screenshot

**Alternative:** I can help you create a screenshot if needed.

#### Store Icon (Required - 440x280)

You need a small promotional tile (440x280 pixels).

This can be a simple image with:
- Aglit AI logo
- Text: "Browser Automation Bridge"
- Background color

#### Privacy Practices

**Single purpose:**
```
Browser automation bridge for the Aglit AI desktop application
```

**Permission justifications:**
- Chrome auto-fills this from manifest

**Privacy policy URL:** (if you have one)
```
https://agli.ai/privacy
```

If you don't have a privacy policy, you can create a simple one or leave blank.

**Support email:**
```
allen@aglit.ai
```

### Step 4: Distribution Settings

**Visibility:** Public

**Regions:** All regions

**Pricing:** Free

### Step 5: Submit

1. Click **"Submit for review"**
2. Wait for email notification (usually 1-3 business days)
3. Extension goes live after approval

---

## After Publishing

### 1. Get Extension ID

Once published, find the extension ID in the dashboard.

It looks like: `abcdefghijklmnopqrstuvwxyz123456`

### 2. Update Native Messaging Manifest

Edit this file:
```
~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.aglit.ai.chrome_bridge.json
```

Update `allowed_origins` with real extension ID:
```json
{
  "allowed_origins": [
    "chrome-extension://YOUR_REAL_EXTENSION_ID/"
  ]
}
```

### 3. Update Desktop App

Edit: `packages/desktop-app/api/src/services/core/browser/chrome-extension-service.ts`

```typescript
const EXTENSION_ID_PROD = 'YOUR_REAL_EXTENSION_ID';
```

### 4. Test Published Extension

1. Remove local unpacked extension
2. Install from Chrome Web Store
3. Test JavaScript execution
4. Verify it works end-to-end

---

## Troubleshooting

### "Extension validation failed"

- Make sure ZIP contains manifest.json in root
- Check manifest is valid JSON
- Ensure all files referenced in manifest exist

### "Missing required assets"

- You need at least 1 screenshot
- You need a 440x280 promotional tile
- Icons must be 16, 32, 48, 128px

### "Review taking too long"

- Typical review time: 1-3 business days
- Complex extensions: up to 1 week
- Check dashboard for status updates

### "Extension rejected"

Common reasons:
- Missing or unclear privacy policy
- Insufficient permission justification
- Misleading description

**Solution:** Address feedback and resubmit

---

## Updating the Extension

To publish version 1.0.1 (or later):

1. Update version in `manifest.json`:
   ```json
   "version": "1.0.1"
   ```

2. Create new ZIP:
   ```bash
   cd packages/chrome-extension
   zip -r ../aglit-ai-chrome-extension-v1.2.6.zip . -x "*.DS_Store" "STORE_ASSETS.md"
   ```

3. Go to dashboard → Click on extension → "Upload Updated Package"

4. Fill in "What's new" section

5. Submit for review

---

## Automated Updates (Optional)

After first manual upload, you can automate future updates:

### One-Time Setup

```bash
./scripts/deploy/setup-chrome-webstore-api.sh
```

This will guide you through:
- Creating Google Cloud project
- Enabling Chrome Web Store API
- Creating OAuth credentials
- Getting refresh token

### Deploy Updates

```bash
./scripts/deploy/deploy-chrome-extension.sh
```

This will:
- Upload new ZIP
- Publish automatically
- Show extension URL

---

## Current Status

✅ Package ready: `aglit-ai-chrome-extension-v1.2.5.zip`
✅ All files included
✅ Manifest valid
⏳ Screenshots needed (at least 1)
⏳ Promotional tile needed (440x280)

**You're 90% ready!** Just need to:
1. Take 1 screenshot
2. Create small tile image (or skip if Chrome allows)
3. Upload and fill form
4. Submit

**Time estimate:** 5-10 minutes

---

## Need Help?

**Creating screenshots:** I can help generate these if you want

**Privacy policy:** I can draft a simple one if needed

**Any other questions:** Just ask!
