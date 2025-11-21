#!/bin/bash

# Debug bundle script - quickly build, install, and test the unsigned desktop app
# This script is optimized for fast iteration during debugging

set -e  # Exit on error

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo -e "${BLUE}🚀 Debug Bundle Script${NC}"
echo -e "${BLUE}=====================${NC}\n"

# Configuration
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_NAME="Aglit AI.app"
RELEASE_DIR="../../release"
APPS_DIR="/Applications"
ENTITLEMENTS_FILE="$SCRIPT_DIR/../entitlements.mac.plist"

# Step 0: Remove stale DMGs so we always install the fresh build
echo -e "${YELLOW}🧹 Step 0: Removing stale DMGs...${NC}"
if [ -d "$RELEASE_DIR" ]; then
    STALE_DMGS=$(find "$RELEASE_DIR" -maxdepth 1 -type f -name "*.dmg")
    if [ -n "$STALE_DMGS" ]; then
        echo "$STALE_DMGS" | while IFS= read -r dmg; do
            [ -n "$dmg" ] && echo "Deleting $dmg"
        done
        find "$RELEASE_DIR" -maxdepth 1 -type f -name "*.dmg" -delete
        echo -e "${GREEN}✓ Removed stale DMGs${NC}"
    else
        echo "No existing DMGs found"
    fi
else
    mkdir -p "$RELEASE_DIR"
    echo "Created release directory at $RELEASE_DIR"
fi

# Step 1: Build unsigned DMG
echo -e "${YELLOW}📦 Step 1: Building unsigned DMG (no signing/notarization)...${NC}"
pnpm run package:dev

# Step 2: Find the latest DMG
echo -e "\n${YELLOW}🔍 Step 2: Locating DMG...${NC}"
DMG_PATH=$(find "$RELEASE_DIR" -name "*.dmg" -type f | head -n 1)

if [ -z "$DMG_PATH" ]; then
    echo -e "${RED}❌ Error: No DMG found in $RELEASE_DIR${NC}"
    exit 1
fi

echo -e "${GREEN}✓ Found: $DMG_PATH${NC}"

# Step 3: Unmount any existing DMG
echo -e "\n${YELLOW}🗑️  Step 3: Cleaning up existing mounts...${NC}"
# Unmount using glob pattern to handle paths with spaces
for vol in /Volumes/Aglit\ AI*; do
    if [ -d "$vol" ]; then
        echo "Unmounting: $vol"
        hdiutil detach "$vol" 2>/dev/null || true
    fi
done

# Step 4: Mount the DMG
echo -e "\n${YELLOW}💿 Step 4: Mounting DMG...${NC}"
hdiutil attach "$DMG_PATH" -nobrowse -quiet

# Find the actual mount point (volume name includes version)
# Use glob pattern to find the newly mounted volume
MOUNTED_DMG_PATH=$(ls -d /Volumes/Aglit\ AI* 2>/dev/null | head -n 1)
if [ -z "$MOUNTED_DMG_PATH" ]; then
    echo -e "${RED}❌ Error: Failed to find mounted DMG${NC}"
    exit 1
fi
echo -e "${GREEN}✓ Mounted at: $MOUNTED_DMG_PATH${NC}"

# Step 5: Kill any running Aglit AI processes
echo -e "\n${YELLOW}⚡ Step 5: Stopping running app...${NC}"
if pkill -f "Aglit AI" 2>/dev/null; then
    echo "Killed running Aglit AI processes"
    # Wait a moment for the process to fully terminate
    sleep 1
else
    echo "No running app found"
fi

# Step 6: Remove old app from /Applications
echo -e "\n${YELLOW}🗑️  Step 6: Removing old app from /Applications...${NC}"
if [ -d "$APPS_DIR/$APP_NAME" ]; then
    echo "Removing existing $APP_NAME..."
    rm -rf "$APPS_DIR/$APP_NAME"
    echo -e "${GREEN}✓ Old app removed${NC}"
else
    echo "No existing app found (fresh install)"
fi

# Step 7: Copy new app to /Applications
echo -e "\n${YELLOW}📋 Step 7: Installing new app to /Applications...${NC}"
cp -R "$MOUNTED_DMG_PATH/$APP_NAME" "$APPS_DIR/"
echo -e "${GREEN}✓ App installed${NC}"

# Step 8: Sign app with entitlements (ad-hoc for debug builds)
echo -e "\n${YELLOW}📝 Step 8: Applying debug code signing with entitlements...${NC}"
if [ -f "$ENTITLEMENTS_FILE" ]; then
    codesign --force --deep --options runtime --timestamp=none \
      --entitlements "$ENTITLEMENTS_FILE" --sign - "$APPS_DIR/$APP_NAME"
    echo -e "${GREEN}✓ App re-signed with entitlements${NC}"
else
    echo -e "${RED}⚠️  Entitlements file not found at $ENTITLEMENTS_FILE; skipping signing${NC}"
fi

# Step 9: Unmount the DMG
echo -e "\n${YELLOW}💿 Step 9: Unmounting DMG...${NC}"
hdiutil detach "$MOUNTED_DMG_PATH" -quiet
echo -e "${GREEN}✓ DMG unmounted${NC}"

# Step 10: Clear quarantine flag (so macOS doesn't block unsigned app)
echo -e "\n${YELLOW}🔓 Step 10: Clearing quarantine flag...${NC}"
# Clear quarantine from the app bundle only (not every file inside - too slow)
xattr -d com.apple.quarantine "$APPS_DIR/$APP_NAME" 2>/dev/null || true
echo -e "${GREEN}✓ Quarantine cleared${NC}"

# Step 11: Launch the app
echo -e "\n${YELLOW}🚀 Step 11: Launching app...${NC}"
open "$APPS_DIR/$APP_NAME"

echo -e "\n${GREEN}✅ Debug bundle complete!${NC}"
echo -e "${BLUE}The app is now running from /Applications/${NC}\n"

# Optional: Show where logs are
echo -e "${BLUE}📝 Debug tips:${NC}"
echo -e "  • Logs: ~/Library/Logs/Aglit AI/"
echo -e "  • Console: tail -f ~/Library/Logs/Aglit\ AI/main.log"
echo -e "  • Quit app: pkill -f 'Aglit AI'"
echo -e "  • Re-run this script: pnpm run debug:bundle\n"
