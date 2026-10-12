#!/bin/bash
set -e

#
# Setup Chrome Web Store API Credentials
#
# This script guides you through setting up API access for automated Chrome Web Store deployments.
#

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
CREDENTIALS_FILE="$PROJECT_ROOT/.chrome-webstore-credentials"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${GREEN}🔧 Chrome Web Store API Setup${NC}"
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""

# Check if credentials already exist
if [ -f "$CREDENTIALS_FILE" ]; then
  echo -e "${YELLOW}⚠️  Credentials file already exists: $CREDENTIALS_FILE${NC}"
  read -p "Overwrite? (y/n) " -n 1 -r
  echo
  if [[ ! $REPLY =~ ^[Yy]$ ]]; then
    echo "Setup cancelled"
    exit 0
  fi
fi

echo -e "${BLUE}This setup requires:${NC}"
echo "1. Chrome Web Store developer account (allen@aglit.ai)"
echo "2. Google Cloud Console project with Chrome Web Store API enabled"
echo "3. OAuth 2.0 Client ID and Secret"
echo ""
echo -e "${YELLOW}Follow these steps:${NC}"
echo ""
echo "━━━ Step 1: Create Google Cloud Project ━━━"
echo "1. Go to: https://console.cloud.google.com/"
echo "2. Create a new project or select existing"
echo "3. Enable Chrome Web Store API:"
echo "   https://console.cloud.google.com/apis/library/chromewebstore.googleapis.com"
echo ""
echo "━━━ Step 2: Create OAuth 2.0 Credentials ━━━"
echo "1. Go to: https://console.cloud.google.com/apis/credentials"
echo "2. Click 'Create Credentials' → 'OAuth client ID'"
echo "3. Application type: 'Desktop app' or 'Web application'"
echo "4. Add authorized redirect URI: http://localhost:8080"
echo "5. Download the client ID and secret"
echo ""
echo "━━━ Step 3: Get Refresh Token ━━━"
echo "1. Use this tool to generate a refresh token:"
echo "   https://github.com/DrewML/chrome-webstore-upload/blob/master/How%20to%20generate%20Google%20API%20keys.md"
echo "   Or use the Google OAuth Playground: https://developers.google.com/oauthplayground/"
echo ""
echo "━━━ Step 4: Get Extension ID ━━━"
echo "1. Upload your extension to Chrome Web Store (manual first upload required)"
echo "2. Go to: https://chrome.google.com/webstore/devconsole"
echo "3. Find your extension ID (32-character string)"
echo ""
echo -e "${YELLOW}Press Enter when ready to input credentials...${NC}"
read

# Collect credentials
echo ""
echo -e "${BLUE}Enter your Chrome Web Store credentials:${NC}"
echo ""

read -p "Extension ID (32 characters): " EXTENSION_ID
read -p "OAuth Client ID: " CLIENT_ID
read -s -p "OAuth Client Secret: " CLIENT_SECRET
echo
read -s -p "Refresh Token: " REFRESH_TOKEN
echo

# Validate inputs
if [ -z "$EXTENSION_ID" ] || [ -z "$CLIENT_ID" ] || [ -z "$CLIENT_SECRET" ] || [ -z "$REFRESH_TOKEN" ]; then
  echo -e "${RED}❌ Error: All fields are required${NC}"
  exit 1
fi

# Create credentials file
echo -e "${BLUE}💾 Saving credentials...${NC}"
cat > "$CREDENTIALS_FILE" << EOF
# Chrome Web Store API Credentials
# DO NOT COMMIT THIS FILE TO GIT
export CHROME_EXTENSION_ID="$EXTENSION_ID"
export CHROME_CLIENT_ID="$CLIENT_ID"
export CHROME_CLIENT_SECRET="$CLIENT_SECRET"
export CHROME_REFRESH_TOKEN="$REFRESH_TOKEN"
EOF

chmod 600 "$CREDENTIALS_FILE"

# Add to .gitignore
if ! grep -q ".chrome-webstore-credentials" "$PROJECT_ROOT/.gitignore" 2>/dev/null; then
  echo ".chrome-webstore-credentials" >> "$PROJECT_ROOT/.gitignore"
  echo -e "${GREEN}✅ Added credentials file to .gitignore${NC}"
fi

echo ""
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${GREEN}✅ Setup Complete!${NC}"
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""
echo -e "${BLUE}Credentials saved to:${NC} $CREDENTIALS_FILE"
echo ""
echo -e "${BLUE}Test your setup:${NC}"
echo "  Aglit extension publishing is retired; use the preinstalled Codex browser extension."
echo ""
echo -e "${RED}⚠️  IMPORTANT: Never commit the credentials file to git${NC}"
echo ""
