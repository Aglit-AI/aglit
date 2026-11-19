#!/usr/bin/env bash
# Read-only: collects each device's Pipeline state over Tailscale SSH into one report.
# Run on Agle:  bash scripts/pipelines/collect-fleet-pipeline-state.sh
# Uses your existing ssh keys/config; BatchMode means it never prompts for passwords.
# Override hosts: HOSTS="allen@aglit.ai miki.tailnet.ts.net" bash ...
set -u
here="$(cd "$(dirname "$0")" && pwd)"
py="$here/summarize-device-pipeline-state.py"
tn=tailnet.ts.net
HOSTS=${HOSTS:-"local aglit@mike.$tn miki.$tn brian.$tn milly.$tn aglit@iris.$tn joe.$tn allens-windows.$tn"}
outdir="$HOME/.aglit-ai/pipelines/fleet-snapshots"; mkdir -p "$outdir"
out="$outdir/$(date -u +%Y%m%dT%H%M%SZ).txt"
opts=(-o BatchMode=yes -o ConnectTimeout=8 -o StrictHostKeyChecking=accept-new)
{
  for h in $HOSTS; do
    echo "=================== $h"
    if [ "$h" = local ]; then python3 "$py"; continue; fi
    # Try POSIX python3 first; fall back to Windows (python / py) via PowerShell-free stdin.
    if ! ssh "${opts[@]}" "$h" 'python3 -' < "$py" 2>&1; then
      ssh "${opts[@]}" "$h" 'python -' < "$py" 2>&1 || ssh "${opts[@]}" "$h" 'py -3 -' < "$py" 2>&1 || echo "!! $h: unreachable or no python"
    fi
  done
} | tee "$out"
echo; echo "Saved: $out"
