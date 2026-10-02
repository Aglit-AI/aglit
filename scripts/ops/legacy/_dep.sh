#!/bin/zsh
set -euo pipefail
cd "${0:A:h}/../../.."
exec pnpm --filter @aglit-ai/desktop-app run deploy:managed -- --managed-device 591197d57223499c --skip-checks
