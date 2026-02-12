#!/bin/bash
set -e

#
# Deploy Chrome Extension to Chrome Web Store
#
# This script automates uploading the extension to Chrome Web Store using the Chrome Web Store API.
#
# Prerequisites:
# 1. Chrome Web Store developer account (allen@aglit.ai)
# 2. OAuth 2.0 Client ID and Client Secret from Google Cloud Console
# 3. Refresh token for authentication
#
# Setup instructions: See README in this directory
#

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
EXTENSION_DIR="$PROJECT_ROOT/packages/chrome-extension"
MANIFEST_PATH="$EXTENSION_DIR/manifest.json"
VERSION="$(node -p "require('${MANIFEST_PATH}').version")"
ZIP_FILE="$PROJECT_ROOT/packages/aglit-ai-chrome-extension-v${VERSION}.zip"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Configuration (load from environment or .env file)
CREDENTIALS_FILE="$PROJECT_ROOT/.chrome-webstore-credentials"

if [ -f "$CREDENTIALS_FILE" ]; then
  echo -e "${BLUE}📝 Loading credentials from $CREDENTIALS_FILE${NC}"
  source "$CREDENTIALS_FILE"
fi

# Check required environment variables
if [ -z "$CHROME_EXTENSION_ID" ]; then
  echo -e "${RED}❌ Error: CHROME_EXTENSION_ID not set${NC}"
  echo "Please set up your credentials first. Run: ./scripts/deploy/setup-chrome-webstore-api.sh"
  exit 1
fi

if [ -z "$CHROME_CLIENT_ID" ] || [ -z "$CHROME_CLIENT_SECRET" ] || [ -z "$CHROME_REFRESH_TOKEN" ]; then
  echo -e "${RED}❌ Error: Chrome Web Store API credentials not configured${NC}"
  echo "Please set up your credentials first. Run: ./scripts/deploy/setup-chrome-webstore-api.sh"
  exit 1
fi

echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${GREEN}🚀 Deploying Aglit AI Chrome Extension${NC}"
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""

# Step 1: Verify extension package exists
echo -e "${BLUE}1️⃣  Verifying extension package...${NC}"
if [ ! -f "$ZIP_FILE" ]; then
  echo -e "${RED}❌ Extension package not found: $ZIP_FILE${NC}"
  echo "Please run: cd packages/chrome-extension && zip -r ../aglit-ai-chrome-extension-v${VERSION}.zip . -x \"*.DS_Store\" \"STORE_ASSETS.md\""
  exit 1
fi
echo -e "${GREEN}✅ Extension package found: $(basename $ZIP_FILE)${NC}"
echo ""

# Step 2: Get access token
echo -e "${BLUE}2️⃣  Getting access token...${NC}"
ACCESS_TOKEN_RESPONSE=$(curl -s -X POST "https://oauth2.googleapis.com/token" \
  -d "client_id=$CHROME_CLIENT_ID" \
  -d "client_secret=$CHROME_CLIENT_SECRET" \
  -d "refresh_token=$CHROME_REFRESH_TOKEN" \
  -d "grant_type=refresh_token")

ACCESS_TOKEN=$(echo "$ACCESS_TOKEN_RESPONSE" | grep -o '"access_token":"[^"]*' | cut -d'"' -f4)

if [ -z "$ACCESS_TOKEN" ]; then
  echo -e "${RED}❌ Failed to get access token${NC}"
  echo "Response: $ACCESS_TOKEN_RESPONSE"
  exit 1
fi
echo -e "${GREEN}✅ Access token obtained${NC}"
echo ""

# Step 3: Upload extension
echo -e "${BLUE}3️⃣  Uploading extension to Chrome Web Store...${NC}"
UPLOAD_RESPONSE=$(curl -s -X PUT \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "x-goog-api-version: 2" \
  -T "$ZIP_FILE" \
  "https://www.googleapis.com/upload/chromewebstore/v1.1/items/$CHROME_EXTENSION_ID")

# Check for errors in response
if echo "$UPLOAD_RESPONSE" | grep -q '"uploadState":"SUCCESS"'; then
  echo -e "${GREEN}✅ Extension uploaded successfully${NC}"
else
  echo -e "${RED}❌ Upload failed${NC}"
  echo "Response: $UPLOAD_RESPONSE"
  exit 1
fi
echo ""

# Step 4: Publish extension
echo -e "${BLUE}4️⃣  Publishing extension...${NC}"
echo -e "${YELLOW}⚠️  This will make the extension live on Chrome Web Store${NC}"
read -p "Continue? (y/n) " -n 1 -r
echo
if [[ ! $REPLY =~ ^[Yy]$ ]]; then
  echo -e "${YELLOW}⏸️  Deployment paused. Extension uploaded but not published.${NC}"
  echo "To publish manually, go to: https://chrome.google.com/webstore/devconsole"
  exit 0
fi

PUBLISH_RESPONSE=$(curl -s -X POST \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "x-goog-api-version: 2" \
  -H "Content-Length: 0" \
  "https://www.googleapis.com/chromewebstore/v1.1/items/$CHROME_EXTENSION_ID/publish")

if echo "$PUBLISH_RESPONSE" | grep -q '"status":\["OK"\]'; then
  echo -e "${GREEN}✅ Extension published successfully!${NC}"
else
  echo -e "${RED}❌ Publish failed${NC}"
  echo "Response: $PUBLISH_RESPONSE"
  exit 1
fi
echo ""

# Step 5: Summary
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${GREEN}🎉 Deployment Complete!${NC}"
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""
echo -e "${BLUE}Extension URL:${NC}"
echo "https://chrome.google.com/webstore/detail/$CHROME_EXTENSION_ID"
echo ""
echo -e "${YELLOW}⏳ Note: It may take a few minutes for the update to be available to users${NC}"
echo ""
