#!/bin/zsh
set -u
echo "LOCAL_DOTNET:"
command -v dotnet || true
ls /usr/local/share/dotnet/dotnet 2>/dev/null || true
ls "$HOME/.dotnet/dotnet" 2>/dev/null || true
ls /opt/homebrew/opt/dotnet/bin/dotnet 2>/dev/null || true
echo "SSH_ALLENS_WINDOWS:"
ssh -o BatchMode=yes -o ConnectTimeout=8 allen@aglit.ai "echo HOST_OK && whoami && hostname" || echo "allens-windows ssh failed: $?"
echo "SSH_ALLENS_WINDOW:"
ssh -o BatchMode=yes -o ConnectTimeout=8 allen@aglit.ai "echo HOST_OK && whoami && hostname" || echo "allens-window ssh failed: $?"
