#!/bin/zsh
set -euo pipefail
ssh -o BatchMode=yes -o ConnectTimeout=20 allen@aglit.ai 'find /tmp -maxdepth 1 -name aglit-vm-tahoe-base-*.tvm -print -delete; echo CLEANED'
