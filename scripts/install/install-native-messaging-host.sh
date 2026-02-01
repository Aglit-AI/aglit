#!/bin/bash
set -e

#
# Install Chrome Native Messaging Host for Aglit AI Extension
#
# This script installs the native messaging host manifest that allows
# the Chrome extension to communicate with the Aglit AI desktop app.
#

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
NATIVE_HOST_SCRIPT="$PROJECT_ROOT/packages/desktop-app/api/src/services/core/browser/chrome-native-host.js"
MANIFEST_DIR="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
MANIFEST_FILE="$MANIFEST_DIR/com.aglit.ai.chrome_bridge.json"

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${GREEN}📦 Installing Chrome Native Messaging Host${NC}"
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""

# Verify native host script exists
if [ ! -f "$NATIVE_HOST_SCRIPT" ]; then
  echo -e "${RED}❌ Native host script not found: $NATIVE_HOST_SCRIPT${NC}"
  exit 1
fi

# Make script executable
chmod +x "$NATIVE_HOST_SCRIPT"
echo -e "${BLUE}✅ Native host script is executable${NC}"

# Create manifest directory
mkdir -p "$MANIFEST_DIR"
echo -e "${BLUE}✅ Manifest directory created${NC}"

# Create manifest file
cat > "$MANIFEST_FILE" << EOF
{
  "name": "com.aglit.ai.chrome_bridge",
  "description": "Aglit AI Chrome Extension Bridge",
  "path": "$NATIVE_HOST_SCRIPT",
  "type": "stdio",
  "allowed_origins": [
    "chrome-extension://*/"
  ]
}
EOF

echo -e "${BLUE}✅ Manifest file created${NC}"
echo ""
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${GREEN}✅ Installation Complete!${NC}"
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""
echo -e "${BLUE}Manifest installed at:${NC}"
echo "$MANIFEST_FILE"
echo ""
echo -e "${BLUE}Native host script:${NC}"
echo "$NATIVE_HOST_SCRIPT"
echo ""
echo -e "${YELLOW}⚠️  After installing the Chrome extension, update the manifest${NC}"
echo -e "${YELLOW}   with the real extension ID (replace the wildcard)${NC}"
echo ""
echo -e "${BLUE}Test the integration:${NC}"
echo "  node test-chrome-extension-integration.js"
echo ""
