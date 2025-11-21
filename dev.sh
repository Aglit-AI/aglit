#!/bin/bash
# Development starter script for Aglit AI monorepo
# Runs the dev script only on root, skipping workspaces

exec pnpm run dev:root
