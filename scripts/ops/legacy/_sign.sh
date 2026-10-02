#!/bin/zsh
codesign -dv --verbose=2 "/Users/admin/.aglit-ai/deploy/aglit-ai/release/mac-arm64/Aglit AI.app" 2>&1 | head -20
