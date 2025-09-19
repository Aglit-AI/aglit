#!/bin/bash

# MCP Server Wrapper Script
# This script sources the user's shell environment before starting the MCP server
# to ensure all environment variables (like API keys) are available

# Determine user's shell and source appropriate config
SHELL_NAME=$(basename "$SHELL")
USER_HOME="$HOME"

# Source shell configuration files to load environment variables
case "$SHELL_NAME" in
    "zsh")
        [ -f "$USER_HOME/.zshrc" ] && source "$USER_HOME/.zshrc"
        [ -f "$USER_HOME/.zprofile" ] && source "$USER_HOME/.zprofile"
        ;;
    "bash")
        [ -f "$USER_HOME/.bashrc" ] && source "$USER_HOME/.bashrc"
        [ -f "$USER_HOME/.bash_profile" ] && source "$USER_HOME/.bash_profile"
        [ -f "$USER_HOME/.profile" ] && source "$USER_HOME/.profile"
        ;;
    *)
        # Fallback - try common config files
        [ -f "$USER_HOME/.profile" ] && source "$USER_HOME/.profile"
        ;;
esac

# Source additional common environment files
[ -f "$USER_HOME/.env" ] && source "$USER_HOME/.env"

# Get the directory where this script is located
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

# Start the MCP server with all arguments passed through
exec node "$PROJECT_DIR/node_modules/@aglit-ai/api/dist/standalone/mcp-stdio-server.js" "$@"
