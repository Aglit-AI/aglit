#!/usr/bin/env python3
"""Read-only summary of this device's Pipeline state. Prints no secrets.
Usage: python3 summarize-device-pipeline-state.py   (also works piped over ssh: ssh host python3 - < this)"""
import json, os, glob, time, socket, subprocess, shutil
home = os.path.expanduser('~')
root = os.path.join(home, '.aglit-ai', 'pipelines')
dev = os.path.join(root, 'device')
def load(p):
    try: return json.load(open(p))
    except Exception as e: return {'_error': type(e).__name__ + ': ' + str(e)[:200]}
def ago(ts):
    return f'{(time.time()-ts)/3600:.1f}h ago'
print(f'## host={socket.gethostname()} user={os.environ.get("USER") or os.environ.get("USERNAME")} now={time.strftime("%Y-%m-%dT%H:%M:%S%z")}')
du = shutil.disk_usage(home); print(f'disk free: {du.free/1e9:.1f} GB')
try:
    la = os.getloadavg(); print(f'load avg: {la[0]:.1f} {la[1]:.1f} {la[2]:.1f} cpus={os.cpu_count()}')
except Exception:
    pass
def app_data():
    if os.name == 'nt': return os.environ.get('APPDATA', os.path.join(home, 'AppData', 'Roaming'))
    return os.path.join(home, 'Library', 'Application Support')
# Production Computer Use uses ~/.aglit-ai/pipelines/device; Staging and Dev profiles
# keep their own queue in <userData>/pipelines (desktop-app device-pipeline-runtime.ts).
# The Staging app's userData nests the profile: e.g. Mac
# '~/Library/Application Support/Aglit Computer Use (Staging)/Aglit AI (Staging)/pipelines'.
# Discover every store that has a state.json instead of guessing folder names.
def discover_stores():
    found = []
    for pat in ('*/pipelines/state.json', '*/*/pipelines/state.json'):
        for f in glob.glob(os.path.join(glob.escape(app_data()), pat)):
            d = os.path.dirname(f)
            rel = os.path.relpath(d, app_data())
            if any(x in rel for x in ('.failed-', '.recovery-', 'Rehearsal', 'Pipeline Recovery')):
                continue
            found.append((rel, d))
    return sorted(found)
stores = [('production (Computer Use)', dev)] + discover_stores()
def summarize_store(label, dev):
    if not os.path.isdir(dev):
        print(f'[{label}] no store at {dev}'); return
    print(f'[{label}] store {dev}')
    if True:
        st = load(os.path.join(dev, 'state.json'))
        repos = st.get('repositories', {}) or {}; pipes = st.get('pipelines', {}) or {}
        print(f'state.json: {len(repos)} repositories, {len(pipes)} pipelines' + (f' ERROR {st["_error"]}' if '_error' in st else ''))
        for rid, r in repos.items():
            print('  repo', rid, {k: r.get(k) for k in ('repositoryUrl','branch','sourceCommit','lastCheckedAt','admissionHold','configurationErrors')}, 'lastError=' + str(r.get('lastError'))[:300])
        for pid, p in pipes.items():
            cfg = p.get('config') or {}
            runs = p.get('runIds') or []
            print('  pipeline', cfg.get('name') or pid, {k: p.get(k) for k in ('packagePath','sourceCommit','status','waitReason','activeRunId','admissionHold')}, f'runs={len(runs)} last={runs[-3:]}')
        sel = load(os.path.join(dev, 'controller-selection.json'))
        cand = (sel.get('candidate') or {}).get('manifest') or {}
        print('controller-selection:', sel.get('phase'), 'source', cand.get('sourceCommit'), 'created', cand.get('createdAt'), 'pid', (sel.get('occurrence') or {}).get('pid'))
        recent = sorted((os.path.getmtime(f), f) for f in glob.glob(os.path.join(dev, '**', '*'), recursive=True) if os.path.isfile(f))[-12:]
        print('newest files in device/:')
        for m, f in reversed(recent): print(f'  {ago(m):>10}  {os.path.relpath(f, dev)}')
for label, d in stores: summarize_store(label, d)
if os.path.isdir(root):
    dirs = sorted(((os.path.getmtime(d), d) for d in glob.glob(os.path.join(root, '*')) if os.path.isdir(d)), reverse=True)[:12]
    print('newest pipeline work dirs:')
    for m, d in dirs: print(f'  {ago(m):>10}  {os.path.basename(d)}')
if os.name != 'nt':
    for cmd in (['launchctl', 'list'], ['pgrep', '-fl', 'poll-repository|pipeline-controller|device-pipeline']):
        try:
            out = subprocess.run(cmd, capture_output=True, text=True, timeout=10).stdout
            lines = [l for l in out.splitlines() if 'aglit' in l.lower() or cmd[0] == 'pgrep']
            print(' '.join(cmd[:2]) + ':'); [print('  ' + l[:200]) for l in lines[:15]]
        except Exception as e: print(cmd[0], 'unavailable', e)
    for label, d in stores:
        f = os.path.join(d, 'owner.sqlite')
        if not os.path.exists(f): continue
        try:
            out = subprocess.run(['lsof', f], capture_output=True, text=True, timeout=10).stdout
            print(f'[{label}] owner.sqlite lock holders:'); [print('  ' + l[:160]) for l in out.splitlines()[1:6]] or print('  none')
        except Exception as e: print('lsof unavailable', e)
