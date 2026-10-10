#!/usr/bin/env bash
# sync-windows.sh — Continuous one-way file sync from macOS to Windows dev machine.
#
# Uses fswatch to detect local changes and rsync over SSH to push them.
# Only syncs source files (excludes node_modules, dist, .git, native Swift builds, etc.).
#
# Usage:
#   pnpm run sync:windows                          # Watch only (no initial sync)
#   pnpm run sync:windows -- --rsync               # Run initial rsync then watch
#   scripts/sync/sync-windows.sh --initial-only    # Run one initial rsync and exit
#   WINDOWS_HOST=allens-windows pnpm run sync:windows  # Custom host
#   WINDOWS_DEST='D:\Projects\aglit-ai' pnpm run sync:windows  # Custom dest
#
# Prerequisites:
#   - fswatch: brew install fswatch
#   - SSH key configured for the Windows machine (ssh shiki@allens-windows)
#
# To set up SSH key (one time):
#   ssh-copy-id shiki@allens-windows

set -euo pipefail

# Parse command line arguments
FROZEN_SOURCE="${AGLIT_WINDOWS_FROZEN_SOURCE:-}"
FROZEN_REQUESTED=0
if [ "${AGLIT_WINDOWS_FROZEN_SOURCE+x}" = x ]; then FROZEN_REQUESTED=1; fi
INITIAL_SYNC="${INITIAL_SYNC:-0}"
INITIAL_ONLY="${INITIAL_ONLY:-0}"
for arg in "$@"; do
  case $arg in
    --frozen-source=*)
      FROZEN_REQUESTED=1
      FROZEN_SOURCE="${arg#*=}"
      ;;
    --frozen-source)
      echo "Use --frozen-source=<reviewed-commit>; a nonempty revision is required" >&2
      exit 2
      ;;
    --rsync)
      INITIAL_SYNC=1
      ;;
    --initial-only)
      INITIAL_SYNC=1
      INITIAL_ONLY=1
      ;;
  esac
done

WINDOWS_HOST="${WINDOWS_HOST:-allens-windows}"
WINDOWS_USER="${WINDOWS_USER:-shiki}"
WINDOWS_DEST="${WINDOWS_DEST:-Projects/aglit-ai}"
REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DEBOUNCE_SECS="${DEBOUNCE_SECS:-0.5}"

# rsync destination — works with OpenSSH on Windows (ships with Windows 10+)
# The path uses forward slashes which rsync/OpenSSH handle correctly.
RSYNC_DEST="${WINDOWS_USER}@${WINDOWS_HOST}:${WINDOWS_DEST}/"

# Exclusions — match .gitignore + robocopy exclusions from provision.ps1
RSYNC_EXCLUDES=(
  # Version control & package managers
  --exclude='.git/'
  --exclude='node_modules/'
  --exclude='.pnpm-store/'

  # Build outputs
  --exclude='dist/'
  --exclude='dist-electron/'
  --exclude='dist-dev/'
  --exclude='dist-test/'
  --exclude='out/'
  --exclude='build/'
  --exclude='release/'
  --exclude='artifacts/'
  --exclude='coverage/'
  --exclude='cdktf.out/'

  # Native macOS builds (Swift packages, not useful on Windows)
  --exclude='packages/desktop-app/native/'
  --exclude='*.xcodeproj/'
  --exclude='*.xcworkspace/'
  --exclude='*.icns'
  --exclude='packages/desktop-app/resources/playwright-browsers/'

  # Large ML model files (macOS-specific MLX format)
  --exclude='*.safetensors'
  --exclude='*.gguf'
  --exclude='.ollama/'

  # Environment and secrets
  --exclude='.env.development'
  --exclude='.env.production'
  --exclude='.env.local'
  --exclude='.env*.local'
  --exclude='credentials.json'
  --exclude='oauth-tokens.json'
  --exclude='gha-creds-*.json'
  --exclude='*.keystore'
  --exclude='*.jks'
  --exclude='*.p12'
  --exclude='*.mobileprovision'
  --exclude='*.p8'

  # Databases
  --exclude='*.sqlite'
  --exclude='*.sqlite-shm'
  --exclude='*.sqlite-wal'

  # Caches and temp files
  --exclude='.DS_Store'
  --exclude='.deploy-state/'
  --exclude='*.tsbuildinfo'
  --exclude='.cache/'
  --exclude='__pycache__/'
  --exclude='.mypy_cache/'
  --exclude='.venv*/'
  --exclude='venv/'
  --exclude='env/'
  --exclude='ENV/'
  --exclude='.wrangler/'
  --exclude='*.log'
  --exclude='logs/'
  --exclude='tmp-*'
  --exclude='temp-*'
  --exclude='*.pid'

  # Generated files (rebuilt on Windows side)
  --exclude='packages/desktop-app/src/generated/'
  --exclude='packages/desktop-app/api/src/generated/'
  --exclude='packages/types/src/generated/'

  # VM artifacts (huge disk images)
  --exclude='scripts/vm/**/artifacts/'

  # Wrangler state
  --exclude='packages/public-api/.wrangler/'

  # Test artifacts
  --exclude='docs/remote-access/screenshots/'
  --exclude='docs/remote-access/*.html'
  --exclude='test-artifacts/'
  --exclude='test-results/'
  --exclude='playwright-report/'
)

# fswatch exclusions (patterns that trigger rebuilds)
FSWATCH_EXCLUDES=(
  --exclude='\.git'
  --exclude='node_modules'
  --exclude='\.DS_Store'
  --exclude='dist'
  --exclude='\.tsbuildinfo'
  --exclude='__pycache__'
  --exclude='\.sqlite'
  --exclude='\.log$'
  --exclude='artifacts'
)

log() {
  echo "[$(date +%H:%M:%S)] $*"
}

check_prereqs() {
  if [ "${INITIAL_ONLY}" != "1" ] && ! command -v fswatch &>/dev/null; then
    echo "Error: fswatch is not installed. Install with: brew install fswatch"
    exit 1
  fi
  if ! command -v rsync &>/dev/null; then
    echo "Error: rsync is not installed."
    exit 1
  fi
}

check_ssh() {
  log "Checking SSH connection to ${WINDOWS_USER}@${WINDOWS_HOST}..."
  if ! ssh -o ConnectTimeout=5 -o BatchMode=yes "${WINDOWS_USER}@${WINDOWS_HOST}" "echo ok" &>/dev/null; then
    echo "Error: Cannot SSH to ${WINDOWS_USER}@${WINDOWS_HOST}"
    echo ""
    echo "Make sure:"
    echo "  1. The Windows machine is reachable: ping ${WINDOWS_HOST}"
    echo "  2. OpenSSH Server is enabled on Windows (Settings > Apps > Optional Features > OpenSSH Server)"
    echo "  3. SSH key is set up: ssh-copy-id ${WINDOWS_USER}@${WINDOWS_HOST}"
    echo ""
    echo "To test manually: ssh ${WINDOWS_USER}@${WINDOWS_HOST}"
    exit 1
  fi
  log "SSH connection OK."
}

do_sync() {
  if ! ssh -o BatchMode=yes "${WINDOWS_USER}@${WINDOWS_HOST}" "where rsync" &>/dev/null; then
    log "Remote rsync is unavailable; using the filtered tar-over-SSH fallback."
    ssh -o BatchMode=yes "${WINDOWS_USER}@${WINDOWS_HOST}" \
      "powershell -NoProfile -Command \"New-Item -ItemType Directory -Force -Path '${WINDOWS_DEST}' | Out-Null; tar.exe -xzf - -C '${WINDOWS_DEST}'\"" < <(
        cd "${REPO_ROOT}"
        git ls-files -co --exclude-standard -z | tar --null -T - -czf -
      )
    return $?
  fi
  # Note: --delete omitted because macOS openrsync (protocol 29) has
  # compatibility issues with cwrsync (protocol 32) when using --delete.
  # Files removed locally won't be removed on Windows; run a manual
  # rsync --delete from a machine with GNU rsync if needed.
  rsync -az \
    "${RSYNC_EXCLUDES[@]}" \
    "${REPO_ROOT}/" \
    "${RSYNC_DEST}" 2>&1
  return $?
}

# Explicit release export: committed tracked bytes only, never overlay a dev tree.
# Usage: pnpm run sync:windows -- --frozen-source=<reviewed-commit>
# The receipt's three hashes are required by allens-window-build-prod.ps1.
frozen_export() {
  command -v python3 >/dev/null || { echo "python3 is required for frozen exports" >&2; return 1; }
  python3 - "$REPO_ROOT" "$FROZEN_SOURCE" "$WINDOWS_USER" "$WINDOWS_HOST" <<'PY_FROZEN'
import base64, hashlib, io, json, os, pathlib, subprocess, sys, tarfile, tempfile, uuid
root, revision, user, host = sys.argv[1:]
import re
if not re.fullmatch(r'allens-[a-z0-9-]+(?:\.tail[0-9a-z]+\.ts\.net)?',host) or not re.fullmatch(r'[A-Za-z0-9_-]+',user):
    raise SystemExit('Frozen exports require an existing trusted allens-* builder account')
def git(*args):
    return subprocess.check_output(['git','-C',root,*args])
commit = git('rev-parse','--verify','--end-of-options',revision+'^{commit}').decode().strip()
if len(commit) != 40 or any(c not in '0123456789abcdef' for c in commit):
    raise SystemExit('Exact committed source required')
# Keep runtime/configuration, build output and proof media outside source exports.
# Committed generated contracts/defaults are source inputs; untracked output is never listed.
def excluded(name):
    parts = pathlib.PurePosixPath(name).parts
    blocked = {'.git','.agents','.codex','node_modules','.pnpm-store','.build','dist','dist-electron',
               'dist-dev','dist-test','out','coverage','test-artifacts','test-results','playwright-report',
               '.wrangler','__pycache__','.cache','screenshots','proof-media'}
    return (any(p in blocked for p in parts) or any(p.startswith('.env') for p in parts) or
        name.startswith(('scripts/vm/','docs/remote-access/','packages/desktop-app/python-standalone',
                         'packages/desktop-app/resources/python-standalone')) or
        name.endswith(('.sqlite','.sqlite-wal','.sqlite-shm','.safetensors','.gguf','.p12','.p8',
                       '.jks','.keystore','.mobileprovision','.icns','.swift','.mp4','.mov','.webm')) or
        parts[-1] in {'credentials.json','oauth-tokens.json','CLAUDE.md','GEMINI.md','QWEN.md'} or parts[-1].startswith('gha-creds-'))
entries = []; object_ids = {}
for row in git('ls-tree','-rz','--full-tree',commit).split(b'\0'):
    if not row: continue
    metadata, raw = row.split(b'\t',1); name = raw.decode('utf8')
    if excluded(name): continue
    mode, kind, oid = metadata.decode().split()
    if kind != 'blob' or mode not in ('100644','100755'):
        raise SystemExit('Unsupported frozen source entry: '+name)
    if (name.startswith('/') or any(p in ('.','..') for p in name.split('/')) or
        any(ord(c)<32 or c in '\\:<>"|?*' for c in name) or len(name) > 220 or
        any(p.endswith((' ','.')) or re.match(r'^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)',p,re.I) for p in name.split('/'))):
        raise SystemExit('Unsafe Windows source path: '+name)
    if name.startswith('.aglit-frozen-source'): raise SystemExit('Reserved export proof path')
    entries.append(name); object_ids[name] = oid
if not entries or len(entries) > 30000: raise SystemExit('Frozen source inventory exceeds bounds')
if len({name.lower() for name in entries}) != len(entries): raise SystemExit('Windows path collision')
entry_names = set(entries)
required_defaults = {
    'packages/types/src/defaults/generated/agents.generated.json',
    'packages/types/src/defaults/generated/browser-profiles.generated.json',
    'packages/types/src/defaults/generated/container-profiles.generated.json',
}
if not required_defaults.issubset(entry_names):
    raise SystemExit('Frozen source is missing committed default-profile build inputs')
with tempfile.TemporaryDirectory(prefix='aglit-frozen-windows-') as stage:
    archive = os.path.join(stage,'source.tar'); inventory = []; total = 0
    with tarfile.open(archive,'w') as output:
        for offset in range(0,len(entries),128):
            payload = git('archive','--format=tar',commit,'--',*entries[offset:offset+128])
            with tarfile.open(fileobj=io.BytesIO(payload)) as batch:
                for member in batch:
                    if member.isdir(): continue
                    if not member.isfile() or member.name not in entry_names: raise SystemExit('Unexpected archive entry')
                    if member.size > 128*1024*1024: raise SystemExit('Source file exceeds bound')
                    total += member.size
                    if total > 1024*1024*1024: raise SystemExit('Source archive exceeds bound')
                    data = batch.extractfile(member).read()
                    if hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest() != object_ids[member.name]:
                        raise SystemExit('Archive bytes differ from committed source: '+member.name)
                    inventory.append({'path':member.name,'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()})
                    output.addfile(member,io.BytesIO(data))
        if {entry['path'] for entry in inventory} != entry_names or len(inventory) != len(entries):
            raise SystemExit('Git export attributes omitted or duplicated committed source')
        inventory.sort(key=lambda value:value['path'])
        manifest = json.dumps({'version':1,'sourceCommit':commit,'sourceTree':git('rev-parse',commit+'^{tree}').decode().strip(),
            'files':inventory},sort_keys=True,separators=(',',':')).encode()
        info = tarfile.TarInfo('.aglit-frozen-source.json'); info.size=len(manifest); info.mode=0o600
        output.addfile(info,io.BytesIO(manifest))
    manifest_hash=hashlib.sha256(manifest).hexdigest()
    with open(archive,'rb') as stream:
        archive_hash=hashlib.file_digest(stream,'sha256').hexdigest() if hasattr(hashlib,'file_digest') else hashlib.sha256(stream.read()).hexdigest()
    def sftp_quote(path):
        if any(ord(c)<32 or ord(c)==127 or c in '\\"*?[]' for c in path):
            raise SystemExit('Unsafe SFTP batch path')
        return '"'+path+'"'
    local_archive=sftp_quote(archive)
    folder='aglit-frozen-'+commit[:12]+'-'+uuid.uuid4().hex[:12]
    # SFTP owns binary transport; PowerShell stdin is never used for archive bytes.
    def remote(script):
        command=['ssh','-o','BatchMode=yes','-o','ConnectTimeout=10',user+'@'+host,
            'powershell -NoProfile -NonInteractive -EncodedCommand '+base64.b64encode(script.encode('utf-16le')).decode()]
        return subprocess.check_output(command,stdin=subprocess.DEVNULL,timeout=120).decode().strip()
    scope="$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; $p=Join-Path $env:USERPROFILE 'Projects/"+folder+"'; $parent=Split-Path -Parent $p; if(-not(Test-Path -LiteralPath $parent -PathType Container)){throw 'Projects directory missing'}; $check=$parent; while($check){if((Get-Item -LiteralPath $check).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Export ancestor is a link'}; $next=Split-Path -Parent $check; if($next -eq $check){break}; $check=$next}; "
    destination=json.loads(remote(scope+"if(Test-Path -LiteralPath $p){throw 'Frozen destination already exists'}; ConvertTo-Json -Compress -InputObject $p"))
    destination=destination.replace('\\','/')
    if not re.fullmatch(r'[A-Za-z]:/[^\x00-\x1f\x7f"\\*?\[\]<>|]+',destination) or not destination.endswith('/Projects/'+folder):
        raise SystemExit('Unexpected account-owned SFTP destination')
    # mkdir is exclusive and batch mode aborts on failure before put; never overlay a root.
    sftp_path='/'+destination
    batch='mkdir '+sftp_quote(sftp_path)+'\nput '+local_archive+' '+sftp_quote(sftp_path+'/.aglit-frozen-source.tar')+'\n'
    subprocess.run(['sftp','-b','-','-o','BatchMode=yes','-o','ConnectTimeout=10',
        '-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3',user+'@'+host],
        input=batch.encode(),check=True,timeout=600)
    # Recheck account path/links, verify bytes, then extract only into the new owned root.
    remote(scope+"if(-not(Test-Path -LiteralPath $p -PathType Container) -or ((Get-Item -LiteralPath $p).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Frozen destination changed'}; $a=Join-Path $p '.aglit-frozen-source.tar'; if(-not(Test-Path -LiteralPath $a -PathType Leaf) -or ((Get-Item -LiteralPath $a).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Frozen archive missing or linked'}; if((Get-FileHash -LiteralPath $a -Algorithm SHA256).Hash.ToLower() -ne '"+archive_hash+"'){throw 'Frozen archive hash mismatch'}; tar.exe -xf $a -C $p; if($LASTEXITCODE -ne 0){throw 'Frozen extraction failed'}")
    print(json.dumps({'sourceCommit':commit,'sourceTree':git('rev-parse',commit+'^{tree}').decode().strip(),
        'archiveSha256':archive_hash,'manifestSha256':manifest_hash,'files':len(inventory),
        'windowsRoot':'%USERPROFILE%/Projects/'+folder}))
PY_FROZEN
}

# --- Main ---

if [ "$FROZEN_REQUESTED" = 1 ]; then
  [ -n "$FROZEN_SOURCE" ] || { echo "Frozen source revision must not be empty" >&2; exit 2; }
  frozen_export
  exit $?
fi

check_prereqs
check_ssh

if [ "${INITIAL_SYNC}" = "1" ]; then
  log "Running initial full sync to ${WINDOWS_HOST}..."
  if do_sync; then
    log "Initial sync complete."
  else
    log "Warning: Initial sync had errors (exit code $?)."
  fi
fi

if [ "${INITIAL_ONLY}" = "1" ]; then
  exit 0
fi

log "Watching for changes in ${REPO_ROOT}..."
log "Syncing to ${WINDOWS_USER}@${WINDOWS_HOST}:${WINDOWS_DEST}"
log "Press Ctrl+C to stop."
echo ""

# fswatch in batch mode — collects changes over the debounce window, then fires once.
fswatch -o -l "$DEBOUNCE_SECS" \
  "${FSWATCH_EXCLUDES[@]}" \
  "$REPO_ROOT" | while read -r _num_events; do
    log "Changes detected, syncing..."
    if do_sync; then
      log "Sync complete."
    else
      log "Warning: Sync had errors (exit code $?)."
    fi
  done
