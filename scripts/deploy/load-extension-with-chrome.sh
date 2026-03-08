#!/bin/bash
set -e

#
# Load Chrome with Aglit AI Extension Pre-installed
#
# This script closes Chrome and reopens it with the extension loaded
# using the --load-extension command-line flag.
#

EXTENSION_PATH="$HOME/Downloads/aglit-ai-chrome-extension"
if [ ! -d "$EXTENSION_PATH" ]; then
  EXTENSION_PATH="$HOME/Downloads/aglit-chrome-extension"
fi

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
RED='\033[0;31m'
NC='\033[0m'

echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${GREEN}🔄 Loading Chrome with Aglit AI Extension${NC}"
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""

# Check if extension folder exists
if [ ! -d "$EXTENSION_PATH" ]; then
  echo -e "${RED}❌ Extension not found at: $EXTENSION_PATH${NC}"
  echo "Please run: cp -r packages/chrome-extension ~/Downloads/aglit-ai-chrome-extension"
  exit 1
fi

echo -e "${YELLOW}⚠️  This will close all Chrome windows and tabs${NC}"
read -p "Continue? (y/n) " -n 1 -r
echo
if [[ ! $REPLY =~ ^[Yy]$ ]]; then
  echo "Cancelled"
  exit 0
fi

echo ""
echo -e "${BLUE}1️⃣  Closing Chrome...${NC}"
osascript -e 'quit app "Google Chrome"' 2>/dev/null || true
sleep 2

echo -e "${BLUE}2️⃣  Starting Chrome with extension loaded...${NC}"
open -a "Google Chrome" --args --load-extension="$EXTENSION_PATH"
sleep 3

echo -e "${BLUE}3️⃣  Opening chrome://extensions to verify...${NC}"
open -a "Google Chrome" "chrome://extensions"

echo ""
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo -e "${GREEN}✅ Chrome restarted with extension!${NC}"
echo -e "${GREEN}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
echo ""
echo -e "${BLUE}Verify:${NC}"
echo "• Check chrome://extensions page (just opened)"
echo "• Look for 'Aglit AI' extension"
echo "• Extension should be enabled"
echo ""
echo -e "${BLUE}Test integration:${NC}"
echo "  node test-chrome-extension-integration.js"
echo ""
