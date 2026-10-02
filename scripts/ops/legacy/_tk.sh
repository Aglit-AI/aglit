#!/bin/zsh
set -euo pipefail
umask 077
gcloud secrets versions access latest --secret=cloudflare-api-token-aglit-managed-device-orchestrator-prod --project=peak-tide-473203-f4 > /tmp/aglit-cf-r2-gsm.token
wc -c /tmp/aglit-cf-r2-gsm.token
echo GSM_TOKEN_OK
