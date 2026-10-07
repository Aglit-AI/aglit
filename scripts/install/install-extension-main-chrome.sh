#!/bin/bash
# Install Aglit AI Chrome Extension on Main Chrome Profile

set -e

EXTENSION_PATH="$HOME/Library/Application Support/Aglit AI (Dev)/chrome-extension"

echo "🔧 Installing Aglit AI Chrome Extension on Main Chrome"
echo ""

# Check if extension directory exists
if [ ! -d "$EXTENSION_PATH" ]; then
    echo "❌ Extension not found at: $EXTENSION_PATH"
    echo "   Run: node test-chrome-extension.js first"
    exit 1
fi

echo "📁 Extension path: $EXTENSION_PATH"
echo ""

# Open Chrome to the extensions page
echo "🌐 Opening Chrome extensions page..."
open -a "Google Chrome" "chrome://extensions/"

sleep 2

echo ""
echo "📂 Opening extension folder in Finder..."
open "$EXTENSION_PATH"

echo ""
echo "✅ Ready to install!"
echo ""
echo "📋 Manual steps (Chrome should be open now):"
echo "   1. In the Chrome Extensions page:"
echo "      - Enable 'Developer mode' (toggle in top-right corner)"
echo "   2. Click 'Load unpacked' button"
echo "   3. In the Finder window that opened, select the 'chrome-extension' folder"
echo "   4. Click 'Select' or 'Open'"
echo "   5. Extension should now appear in your Chrome toolbar!"
echo ""
echo "💡 Tip: Pin the extension by clicking the puzzle piece icon → Pin Aglit AI"
echo ""
