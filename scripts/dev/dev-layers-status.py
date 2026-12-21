#!/usr/bin/env python3
"""Which source is each Dev layer running, on each Dev device, and what is stale?

Read-only. Run from a checkout that can reach the devices over tailnet SSH:

  python3 scripts/dev/dev-layers-status.py [--files 8] [--all] [--no-fetch]
  HOSTS="local aglit@mike.<tailnet>.ts.net" python3 scripts/dev/dev-layers-status.py

Per device it reports:
  source    the Dev source folder: git commit (and how far behind origin/dev-swarm),
            or, for a synced copy without git, the newest source file's date
  native    the running Computer Use (Dev) process and the compiled generation it
            runs. This one bundle holds electron main, the embedded API server,
            runtime-api provider code, pipeline-app and the in-app CLI code, so
            they are current or stale together. Stale = input files of the running
            generation whose bytes differ from the source folder now.
            Registered API routes and services can also hot-swap inside a running
            generation; that is not visible from outside and is not counted here.
  watcher   whether the source watcher is alive, its last state, and why a
            rebuilt generation has not been started (with how long)
  renderer, private-api, private-web, metro
            the Dev servers for web UI / runtime-ui, the Public API worker, the
            web app and mobile JS. They serve the source folder directly, so a
            running server is current with that folder; a missing one is down.

Side effects, all local to where you run it: `git fetch origin` in this checkout
(skip with --no-fetch); ssh uses BatchMode and StrictHostKeyChecking=accept-new.
Nothing is written on any device and nothing is restarted.

Device mode (used over ssh by the command above): python3 - --probe [files]
"""
import datetime, glob, hashlib, json, os, re, socket, subprocess, sys, time

def tailnet_suffix():
    """Fleet Tailscale MagicDNS suffix: AGLIT_TAILNET_SUFFIX, else `tailscale status --json`."""
    value = os.environ.get('AGLIT_TAILNET_SUFFIX', '')
    for cli in ([] if value else ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']):
        try:
            value = json.loads(subprocess.run([cli, 'status', '--json'], capture_output=True, text=True,
                                              timeout=10, check=True).stdout).get('MagicDNSSuffix') or ''
        except (OSError, ValueError, subprocess.SubprocessError):
            continue
        if value:
            break
    value = value.strip().strip('.').lower()
    if not re.fullmatch(r'[a-z0-9-]+\.ts\.net', value):
        raise SystemExit("Tailnet suffix unavailable: set AGLIT_TAILNET_SUFFIX (<tailnet>.ts.net) or make 'tailscale status --json' work")
    return value


def default_hosts():
    return 'local aglit@mike.%s' % tailnet_suffix()
SERVERS = {'renderer-server': 'renderer (web UI, runtime-ui)', 'private-api': 'private-api (Public API worker)',
           'private-web': 'private-web (web app)', 'metro': 'metro (mobile JS)'}


def iso(seconds):
    return datetime.datetime.fromtimestamp(seconds, datetime.timezone.utc).strftime('%Y-%m-%dT%H:%MZ')


def load(path):
    try:
        with open(path, encoding='utf-8', errors='replace') as handle:
            return json.load(handle)
    except Exception:
        return None


def run(argv, cwd=None, timeout=20):
    try:
        return subprocess.run(argv, cwd=cwd, capture_output=True, text=True, timeout=timeout).stdout
    except Exception:
        return ''


# ---------------------------------------------------------------- device side
def process_table():
    rows = {}
    for line in run(['/bin/ps', '-axo', 'pid=,etime=,args=']).splitlines():
        match = re.match(r'\s*(\d+)\s+(\S+)\s+(.*)$', line)
        if match:
            rows[int(match.group(1))] = (match.group(2), match.group(3))
    return rows


def elapsed_seconds(etime):
    days, _, rest = etime.partition('-') if '-' in etime else ('0', '', etime)
    parts = [int(part) for part in rest.split(':')]
    while len(parts) < 3:
        parts.insert(0, 0)
    return int(days) * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2]


def source_state(source):
    state = {'path': source, 'exists': os.path.isdir(source)}
    if not state['exists']:
        return state
    if os.path.exists(os.path.join(source, '.git')):
        state['git'] = True
        state['head'] = run(['git', '-C', source, 'rev-parse', 'HEAD']).strip()
        state['headAt'] = run(['git', '-C', source, 'log', '-1', '--format=%cI', 'HEAD']).strip()
        state['devSwarm'] = run(['git', '-C', source, 'rev-parse', '--verify', '--quiet', 'refs/remotes/origin/dev-swarm']).strip()
        state['localEdits'] = len([line for line in run(['git', '-C', source, 'status', '--porcelain', '--untracked-files=no']).splitlines() if line.strip()])
    else:
        state['git'] = False
        newest = 0
        for folder in ('packages/desktop-app/electron', 'packages/desktop-app/api/src', 'packages/runtime-api/src', 'packages/runtime-ui/src',
                       'packages/cli/src', 'packages/pipeline-app/src', 'scripts/dev'):
            for base, _dirs, files in os.walk(os.path.join(source, folder)):
                for name in files:
                    try:
                        newest = max(newest, os.path.getmtime(os.path.join(base, name)))
                    except OSError:
                        pass
        state['newestSourceFile'] = iso(newest) if newest else None
    return state


def stale_inputs(generation, source, limit):
    hashes = load(os.path.join(generation, 'source-input-hashes.json'))
    if not isinstance(hashes, dict):
        return None
    prefix = source.rstrip(os.sep) + os.sep
    checked, changed, newest = 0, [], 0
    for path, recorded in hashes.items():
        if not path.startswith(prefix) or os.sep + 'node_modules' + os.sep in path or not isinstance(recorded, str):
            continue
        checked += 1
        try:
            with open(path, 'rb') as handle:
                current = hashlib.sha256(handle.read()).hexdigest()
        except OSError:
            current = None
        if current != recorded:
            modified = os.path.getmtime(path) if current else 0
            newest = max(newest, modified)
            changed.append((modified, path[len(prefix):] + ('' if current else ' (removed)')))
    changed.sort(reverse=True)
    return {'checked': checked, 'changed': len(changed), 'newestChange': iso(newest) if newest else None, 'files': [name for _at, name in changed[:limit]]}


def probe(limit):
    home = os.path.expanduser('~')
    table = process_table()
    out = {'kind': 'aglit-dev-layers-probe-v1', 'host': socket.gethostname(), 'now': iso(time.time()), 'profiles': [], 'servers': []}
    roots = set()
    for pattern in ('.aglit-ai/*/*/Aglit Computer Use', '.aglit-ai/*/Aglit Computer Use'):
        for found in glob.glob(os.path.join(glob.escape(home), pattern)):
            if os.path.exists(os.path.join(found, 'source-app', 'package.json')):
                roots.add(found)
    for root in sorted(roots):
        profile = {'root': root.replace(home, '~')}
        selected = (load(os.path.join(root, 'source-app', 'package.json')) or {}).get('main')
        generations = os.path.join(root, 'watched-generations')

        def generation_of(entry):
            if not isinstance(entry, str) or not entry.startswith(generations + os.sep):
                return None
            return os.path.join(generations, entry[len(generations) + 1:].split(os.sep)[0])

        def describe(directory):
            if not directory or not os.path.isdir(directory):
                return None
            slot = load(os.path.join(directory, '.generation-slot.json')) or {}
            stamp = os.path.join(directory, 'source-input-hashes.json')
            return {'id': os.path.basename(directory)[:8], 'directory': directory, 'source': slot.get('source'),
                    'builtAt': iso(os.path.getmtime(stamp)) if os.path.exists(stamp) else iso(os.path.getmtime(directory))}

        profile['selected'] = describe(generation_of(selected))
        # The process started with this profile's source-app is the Dev app; its
        # launcher's --entry names the generation it actually runs.
        app = [(pid, row) for pid, row in table.items() if row[1].rstrip().endswith(os.path.join(root, 'source-app') + ' --computer-use')]
        launcher = [(pid, row) for pid, row in table.items() if 'run-computer-use.cjs' in row[1] and '--root ' + root + ' ' in row[1] + ' ']
        running = None
        for _pid, row in launcher:
            match = re.search(r'--entry (.+?/desktop-app/electron/main\.js)', row[1])
            if match:
                running = generation_of(match.group(1))
        profile['app'] = [{'pid': pid, 'startedAt': iso(time.time() - elapsed_seconds(row[0]))} for pid, row in app]
        profile['running'] = describe(running)
        profile['runningKnown'] = bool(running)
        basis = profile['running'] or profile['selected']
        source = (basis or {}).get('source') or (load(os.path.join(root, 'source-watch.json')) or {}).get('source')
        if not source and app:
            match = re.match(r'(.+?)/packages/desktop-app/\.cache/', app[0][1][1])
            source = match.group(1) if match else None
        profile['source'] = source_state(source) if source else None
        if basis and source:
            profile['stale'] = stale_inputs(basis['directory'], source, limit)
        watch = load(os.path.join(root, 'source-watch.json')) or {}
        profile['watcher'] = {'pid': watch.get('pid'), 'alive': watch.get('pid') in table, 'status': load(os.path.join(root, 'source-watch-status.json'))}
        events = os.path.join(root, 'source-watch-events.log')
        if os.path.exists(events):
            with open(events, 'rb') as handle:
                handle.seek(max(0, os.path.getsize(events) - 3_000_000))
                lines = [line for line in handle.read().decode('utf-8', 'replace').splitlines() if line.startswith('[source-watch] ')]
            parsed = [re.match(r'\[source-watch\] (\S+) (.*)', line) for line in lines]
            parsed = [(item.group(1), item.group(2)) for item in parsed if item]
            if parsed:
                last = parsed[-1]
                profile['watcher']['last'] = {'at': last[0], 'message': last[1][:200]}
                if last[1].startswith('Native reload deferred') or last[1].startswith('Waiting for executing work'):
                    # How long the app has been refusing to restart, across the alternating reasons.
                    since, reasons = last[0], {}
                    for at, message in reversed(parsed):
                        if not (message.startswith('Native reload deferred') or message.startswith('Waiting for executing work')):
                            break
                        since = at
                        reasons[message[:120]] = reasons.get(message[:120], 0) + 1
                    profile['watcher']['deferredSince'] = since
                    profile['watcher']['deferredReasons'] = sorted(reasons, key=lambda key: -reasons[key])[:3]
        selection = load(os.path.join(root, 'profile', 'pipelines', 'controller-selection.json'))
        if selection:
            profile['pipelineController'] = selection.get('phase')
        out['profiles'].append(profile)
    labels = {}
    for line in run(['/bin/launchctl', 'list']).splitlines():
        parts = line.split('\t')
        if len(parts) == 3 and parts[2].startswith('ai.aglit.development.'):
            labels[parts[2][len('ai.aglit.development.'):]] = parts[0]
    for name, title in SERVERS.items():
        pid = labels.get(name)
        entry = {'name': name, 'title': title, 'installed': name in labels, 'pid': int(pid) if pid and pid.isdigit() else None}
        if entry['pid'] in table:
            entry['startedAt'] = iso(time.time() - elapsed_seconds(table[entry['pid']][0]))
        out['servers'].append(entry)
    print(json.dumps(out))


# ----------------------------------------------------------- coordinator side
def age(stamp, now):
    try:
        then = datetime.datetime.strptime(stamp[:16], '%Y-%m-%dT%H:%M').replace(tzinfo=datetime.timezone.utc)
        minutes = (now - then).total_seconds() / 60
        return '%d min' % minutes if minutes < 120 else '%.1f h' % (minutes / 60) if minutes < 2880 else '%.1f days' % (minutes / 1440)
    except Exception:
        return '?'


def main(argv):
    limit, fetch, show_all = 8, True, False
    index = 0
    while index < len(argv):
        if argv[index] == '--files':
            index += 1
            limit = int(argv[index])
        elif argv[index] == '--no-fetch':
            fetch = False
        elif argv[index] == '--all':
            show_all = True
        else:
            print(__doc__)
            return 0 if argv[index] in ('-h', '--help') else 2
        index += 1
    repo = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    if not os.path.exists(os.path.join(repo, '.git')):
        repo = os.getcwd()
    if fetch:
        run(['git', '-C', repo, 'fetch', '--quiet', 'origin'], timeout=120)
    target = run(['git', '-C', repo, 'rev-parse', '--verify', '--quiet', 'refs/remotes/origin/dev-swarm']).strip()
    target_line = run(['git', '-C', repo, 'log', '-1', '--format=%h %cI %s', target]).strip() if target else ''
    now = datetime.datetime.now(datetime.timezone.utc)
    print('origin/dev-swarm: %s' % (target_line[:110] or 'unknown in this checkout'))
    with open(os.path.abspath(__file__), 'rb') as script:
        code = script.read()
    options = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'StrictHostKeyChecking=accept-new']
    for host in (os.environ.get('HOSTS') or default_hosts()).split():
        command = [sys.executable, '-', '--probe', str(limit)] if host == 'local' else ['ssh'] + options + [host, 'python3 - --probe ' + str(limit)]
        data, error = None, 'no answer'
        try:
            result = subprocess.run(command, input=code, capture_output=True, timeout=180)
            lines = [line for line in result.stdout.decode('utf-8', 'replace').splitlines() if line.startswith('{"kind": "aglit-dev-layers-probe-v1"')]
            if lines:
                data = json.loads(lines[-1])
            else:
                error = (result.stderr.decode('utf-8', 'replace').strip().splitlines() or ['no answer'])[-1][:160]
        except Exception as failure:
            error = str(failure)[:160]
        print()
        if not data:
            print('== %s: unreachable (%s)' % (host, error))
            continue
        print('== %s (%s)' % (data['host'].split('.')[0], 'this device' if host == 'local' else host))
        if not data['profiles']:
            print('  no Dev Computer Use profile found')
        idle = [profile for profile in data['profiles'] if not profile.get('app') and not (profile.get('watcher') or {}).get('alive')]
        if idle and not show_all:
            print('  (%d other Dev profile(s) with no app running; --all lists them)' % len(idle))
        for profile in data['profiles']:
            if profile in idle and not show_all:
                continue
            print('  profile %s' % profile['root'])
            source = profile.get('source')
            if not source or not source.get('exists'):
                print('    source    UNKNOWN or missing: %s' % (source or {}).get('path'))
            elif source.get('git'):
                behind = ''
                if target and source.get('head'):
                    count = run(['git', '-C', repo, 'rev-list', '--count', source['head'] + '..' + target]).strip()
                    behind = ' (current)' if count == '0' else ' (STALE: %s commits behind origin/dev-swarm)' % count if count else ' (commit not in this checkout)'
                print('    source    %s git %s %s%s, %d locally edited tracked file(s)' % (source['path'], source.get('head', '')[:10], source.get('headAt', ''), behind, source.get('localEdits', 0)))
            else:
                print('    source    %s is a copy without git: STALE, newest source file is from %s (%s ago); nothing pulls commits into it'
                      % (source['path'], source.get('newestSourceFile'), age(source.get('newestSourceFile') or '', now)))
            app = profile.get('app') or []
            running, selected = profile.get('running'), profile.get('selected')
            basis = running or selected
            if not app:
                print('    native    Dev app is NOT RUNNING')
            else:
                print('    native    Dev app pid %s started %s; %s generation %s built %s (%s ago)' % (app[0]['pid'], app[0]['startedAt'],
                    'runs' if running else 'running generation unknown; selected', (basis or {}).get('id'), (basis or {}).get('builtAt'), age((basis or {}).get('builtAt') or '', now)))
            if running and selected and running['id'] != selected['id']:
                print('              a newer generation %s (built %s) is ready but NOT STARTED' % (selected['id'], selected['builtAt']))
            stale = profile.get('stale')
            if stale:
                if stale['changed']:
                    print('              STALE: %d of %d input files differ from the source folder; newest change %s' % (stale['changed'], stale['checked'], stale['newestChange']))
                    for name in stale['files']:
                        print('                %s' % name)
                else:
                    print('              current: all %d input files match the source folder' % stale['checked'])
            print('              (this one bundle is electron main, embedded API server, runtime-api, pipeline-app and in-app CLI code)')
            watcher = profile.get('watcher') or {}
            status = watcher.get('status') or {}
            if not watcher.get('pid'):
                print('    watcher   NONE: nothing rebuilds or restarts this Dev app when source changes')
            else:
                print('    watcher   pid %s %s; state %s%s' % (watcher['pid'], 'alive' if watcher.get('alive') else 'NOT RUNNING', status.get('state'),
                    ' since ' + str(status.get('at')) if status.get('at') else ''))
            if watcher.get('deferredSince'):
                print('              restart REFUSED since %s (%s): %s' % (watcher['deferredSince'], age(watcher['deferredSince'], now), '; '.join(watcher.get('deferredReasons') or [])))
            elif watcher.get('last'):
                print('              last: %s %s' % (watcher['last']['at'], watcher['last']['message']))
            if profile.get('pipelineController') and profile['pipelineController'] not in ('ready', 'active'):
                print('    pipeline  Dev pipeline controller is in phase "%s" (not serving)' % profile['pipelineController'])
        installed = [server for server in data['servers'] if server['installed']]
        if not installed:
            print('  servers   NONE installed (no ai.aglit.development.* services): web UI, Public API worker and mobile JS are not served from this device')
        for server in installed:
            print('  %-34s %s' % (server['title'], 'pid %s since %s; serves the source folder directly' % (server['pid'], server.get('startedAt')) if server.get('startedAt') else 'NOT RUNNING'))
    return 0


if __name__ == '__main__':
    if len(sys.argv) >= 2 and sys.argv[1] == '--probe':
        probe(int(sys.argv[2]) if len(sys.argv) > 2 else 8)
    else:
        sys.exit(main(sys.argv[1:]))
