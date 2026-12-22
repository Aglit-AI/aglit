#!/usr/bin/env python3
"""Where is commit X right now, and what is it waiting on, on which device?

Read-only. Run from a checkout that can reach the devices over tailnet SSH
(Agle reaches all of them):

  python3 scripts/pipelines/where-is-commit.py <commit> [--hours 12] [--all] [--no-fetch]
  HOSTS="aglit@mike.<tailnet>.ts.net aglit@miki.<tailnet>.ts.net" python3 scripts/pipelines/where-is-commit.py <commit>

It asks every device for its Staging records (the same stores as
collect-fleet-pipeline-state.sh) and prints, for the commit:
  1. Pipeline runs whose source contains the commit: each step, its device-side
     start/end, and the step or admission the run is waiting on.
  2. Every Staging employee: installed build, whether that build contains the
     commit, and a downloaded update that is waiting to restart (with the reason).

"Contains" is decided with the local git history (git merge-base --is-ancestor),
so the checkout needs the commit.

Side effects, all local to where you run it:
  - it runs `git fetch origin` in this checkout first (remote refs only; no
    branch, index or file changes). Pass --no-fetch to skip it.
  - ssh uses BatchMode and StrictHostKeyChecking=accept-new, so a host seen for
    the first time is added to your known_hosts (a changed key still refuses).
Nothing is written on any device. It prints no secrets.

Device mode (used over ssh by the command above): python3 - --probe [hours]
"""
import datetime, glob, json, os, re, socket, subprocess, sys, time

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
    return 'local aglit@mike.%s aglit@miki.%s aglit@brian.%s aglit@milly.%s aglit@iris.%s allen@joe.%s shiki@eglit.%s' % ((tailnet_suffix(),) * 7)
TERMINAL = ('succeeded', 'failed', 'skipped', 'cancelled', 'interrupted', 'superseded')


def iso(seconds):
    return datetime.datetime.fromtimestamp(seconds, datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def load(path):
    try:
        with open(path, encoding='utf-8', errors='replace') as handle:
            return json.load(handle)
    except Exception:
        return None


# ---------------------------------------------------------------- device side
def package_of(cache_directory):
    # ~/.aglit-ai/pipelines/<package>/external-<id>[/branches/<lane>]
    parts = re.split(r'[\\/]+', str(cache_directory or ''))
    for index, part in enumerate(parts):
        if index and (part.startswith('external-') or part.startswith('pipeline-')):
            lane = parts[index + 2] if len(parts) > index + 2 and parts[index + 1] == 'branches' else None
            return parts[index - 1] + ('/' + lane if lane else '')
    return None


def probe(hours):
    home = os.path.expanduser('~')
    app_data = os.environ.get('APPDATA') if os.name == 'nt' else os.path.join(home, 'Library', 'Application Support')
    since = time.time() - hours * 3600
    out = {'kind': 'aglit-where-is-commit-probe-v1', 'host': socket.gethostname(), 'now': iso(time.time()), 'stores': [], 'installs': [], 'steps': []}
    stores = set()
    for pattern in ('*/pipelines/state.json', '*/*/pipelines/state.json'):
        for found in glob.glob(os.path.join(glob.escape(app_data), pattern)):
            relative = os.path.relpath(found, app_data)
            if 'Staging' in relative and not any(mark in relative for mark in ('.failed-', '.recovery-', 'Rehearsal', 'Pipeline Recovery')):
                stores.add(os.path.dirname(found))
    for store in sorted(stores):
        state = load(os.path.join(store, 'state.json')) or {}
        entry = {'store': os.path.relpath(store, app_data), 'repositories': [], 'pipelines': [], 'runs': []}
        for repository in (state.get('repositories') or {}).values():
            entry['repositories'].append({key: repository.get(key) for key in ('name', 'branch', 'sourceCommit', 'lastCheckedAt', 'admissionHold')})
        if state.get('controllerDrain'):
            entry['controllerDrain'] = state['controllerDrain'].get('requestedAt')
        hold = load(os.path.join(store, 'installed-update-drain.json'))
        if hold and hold.get('since'):
            entry['updateHoldSince'] = iso(hold['since'] / 1000)
        for pipeline_id, pipeline in (state.get('pipelines') or {}).items():
            name = pipeline.get('name') or (pipeline.get('config') or {}).get('name') or pipeline_id
            entry['pipelines'].append({'id': pipeline_id, 'name': name, 'status': pipeline.get('status'), 'sourceCommit': pipeline.get('sourceCommit'),
                'pendingSourceCommit': pipeline.get('pendingSourceCommit'), 'waitReason': pipeline.get('waitReason'),
                'admissionWaitReason': pipeline.get('admissionWaitReason'), 'openRunIds': pipeline.get('openRunIds') or []})
            opened = set(pipeline.get('openRunIds') or [])
            for run_file in glob.glob(os.path.join(glob.escape(store), 'runs', pipeline_id, '*.json')):
                run_id = os.path.basename(run_file)[:-5]
                try:
                    if run_id not in opened and os.path.getmtime(run_file) < since:
                        continue
                except OSError:
                    continue
                run = load(run_file)
                if not run or not run.get('sourceCommit'):
                    continue
                commands = []
                for command in run.get('commands') or []:
                    attempts = command.get('attempts') or []
                    last = attempts[-1] if attempts else {}
                    commands.append({'id': command.get('id'), 'status': command.get('status'), 'wait': command.get('waitReason') or command.get('reason'),
                        'retryAt': command.get('retryAt'), 'attempts': len(attempts), 'kind': last.get('kind'), 'startedAt': last.get('startedAt'),
                        'completedAt': last.get('completedAt'), 'attemptStatus': last.get('status'), 'error': str(last.get('error') or '')[:200] or None,
                        'target': ((last.get('execution') or {}).get('binding') or {}).get('targetDeviceId')})
                deployment = run.get('deployment') or {}
                entry['runs'].append({'pipeline': name, 'id': run.get('id'), 'sourceCommit': run.get('sourceCommit'), 'status': run.get('status'),
                    'createdAt': run.get('createdAt'), 'completedAt': run.get('completedAt'), 'waitReason': run.get('waitReason'),
                    'open': run.get('id') in opened, 'deployment': ({'origin': deployment.get('origin'), 'stage': deployment.get('stage')} if deployment else None),
                    'cancelRequestedAt': run.get('cancelRequestedAt'), 'commands': commands})
        out['stores'].append(entry)
        # Steps this device executed (its own launch and receipt records).
        for launch_file in glob.glob(os.path.join(glob.escape(store), 'external', 'commands', '*', '*', 'launch.json')):
            try:
                if os.path.getmtime(launch_file) < since:
                    continue
            except OSError:
                continue
            launch = load(launch_file) or {}
            receipt = load(os.path.join(os.path.dirname(launch_file), 'receipt.json')) or {}
            if launch.get('sourceCommit'):
                out['steps'].append({'script': launch.get('script'), 'sourceCommit': launch.get('sourceCommit'), 'runId': launch.get('runId'),
                    'package': package_of(launch.get('cacheDirectory')),
                    'startedAt': receipt.get('startedAt'), 'completedAt': receipt.get('completedAt'), 'status': receipt.get('status') or 'launched'})
    for root in sorted(glob.glob(os.path.join(glob.escape(app_data), 'Aglit Computer Use (Staging)'))):
        installed = load(os.path.join(root, 'installation.json'))
        if not installed:
            continue
        install = {'version': installed.get('version'), 'sourceCommit': installed.get('sourceCommit'), 'since': iso(os.path.getmtime(os.path.join(root, 'installation.json')))}
        pending_file = os.path.join(root, 'pending-update.json')
        pending = load(pending_file)
        if pending:
            waiting = pending.get('waiting') or {}
            install['pending'] = {'version': pending.get('runtimeVersion'), 'sourceCommit': (pending.get('runtime') or {}).get('sourceCommit'),
                'stagedAt': iso(os.path.getmtime(pending_file)), 'waitingFor': waiting.get('reason'), 'waitingSince': waiting.get('since')}
        status = load(os.path.join(root, 'last-runtime-status.json')) or {}
        pid = status.get('pid')
        if isinstance(pid, int) and os.name != 'nt':
            try:
                os.kill(pid, 0)
                install['running'] = True
            except ProcessLookupError:
                install['running'] = False
            except Exception:
                install['running'] = True
        out['installs'].append(install)
    print(json.dumps(out))


# ----------------------------------------------------------- coordinator side
def short(value):
    return str(value or '')[:10] or '-'


def clock(value):
    return str(value)[11:19] + 'Z' if value else '-'


def minutes(start, end):
    try:
        a = datetime.datetime.fromisoformat(str(start).replace('Z', '+00:00'))
        b = datetime.datetime.fromisoformat(str(end).replace('Z', '+00:00')) if end else datetime.datetime.now(datetime.timezone.utc)
        return '%.1f min' % ((b - a).total_seconds() / 60)
    except Exception:
        return '-'


def main(argv):
    hours, show_all, fetch, commit = 12.0, False, True, None
    index = 0
    while index < len(argv):
        arg = argv[index]
        if arg == '--hours':
            index += 1
            hours = float(argv[index])
        elif arg == '--all':
            show_all = True
        elif arg == '--no-fetch':
            fetch = False
        elif arg in ('-h', '--help') or arg.startswith('-'):
            print(__doc__)
            return 0 if arg in ('-h', '--help') else 2
        else:
            commit = arg
        index += 1
    if not commit:
        print(__doc__)
        return 2
    repo = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    if not os.path.exists(os.path.join(repo, '.git')):
        repo = os.getcwd()

    def git(*args):
        return subprocess.run(['git', '-C', repo] + list(args), capture_output=True, text=True, timeout=120)

    if fetch:
        git('fetch', '--quiet', 'origin')
    resolved = git('rev-parse', '--verify', '--quiet', commit + '^{commit}')
    if resolved.returncode != 0:
        print('Commit %s is not in %s (fetch it, or pass a full hash present here).' % (commit, repo))
        return 2
    sha = resolved.stdout.strip()
    described = git('log', '-1', '--format=%h %cI %s', sha).stdout.strip()
    on_master = git('merge-base', '--is-ancestor', sha, 'origin/master').returncode == 0
    cache = {}

    def contains(other):
        """True / False, or None when this checkout does not have the other commit."""
        if not other:
            return None
        if other not in cache:
            if git('cat-file', '-e', other + '^{commit}').returncode != 0:
                cache[other] = None
            else:
                cache[other] = git('merge-base', '--is-ancestor', sha, other).returncode == 0
        return cache[other]

    here = os.path.abspath(__file__)
    options = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'StrictHostKeyChecking=accept-new']
    probes = []
    for host in (os.environ.get('HOSTS') or default_hosts()).split():
        label = 'this device' if host == 'local' else host.split('@')[-1].split('.')[0]
        data, error = None, None
        with open(here, 'rb') as script:
            source = script.read()
        commands = [[sys.executable, '-', '--probe', str(hours)]] if host == 'local' else [
            ['ssh'] + options + [host, interpreter + ' - --probe ' + str(hours)] for interpreter in ('python3', 'python', 'py -3')]
        for command in commands:
            try:
                result = subprocess.run(command, input=source, capture_output=True, timeout=90)
            except Exception as failure:
                error = str(failure)[:160]
                continue
            lines = [line for line in result.stdout.decode('utf-8', 'replace').splitlines() if line.startswith('{"kind": "aglit-where-is-commit-probe-v1"')]
            if lines:
                data = json.loads(lines[-1])
                break
            error = (result.stderr.decode('utf-8', 'replace').strip().splitlines() or ['no answer'])[-1][:160]
        if data and re.match(r'^[0-9.]+$', label):
            label = str(data.get('host') or label).split('.')[0]
        probes.append((label, host, data, error))

    print('Commit %s' % described)
    print('  %s' % ('on origin/master' if on_master else 'NOT on origin/master yet: nothing builds it until it is merged'))
    print()
    print('PIPELINES (runs whose source contains the commit; times are the devices\' own records)')
    any_run = False
    for label, host, data, error in probes:
        if not data:
            continue
        for store in data['stores']:
            runs = store['runs']
            if not store['pipelines']:
                continue
            for repository in store['repositories']:
                seen = contains(repository.get('sourceCommit'))
                if seen is False:
                    print('  controller %s has not fetched it yet: %s is at %s (last check %s)%s' % (label, repository.get('branch'), short(repository.get('sourceCommit')),
                        clock(repository.get('lastCheckedAt')), '; admission hold: ' + str(repository['admissionHold'])[:120] if repository.get('admissionHold') else ''))
            holds = [repository.get('admissionHold') for repository in store['repositories']]
            if holds and all(holds):
                # A device that no longer admits runs keeps old records; it is not the controller.
                if show_all:
                    print('  %s is not a controller: %s' % (label, str(holds[0])[:140]))
                continue
            if store.get('controllerDrain') or store.get('updateHoldSince'):
                print('  controller %s is holding new steps for its own app update since %s' % (label, store.get('updateHoldSince') or store.get('controllerDrain')))
            for pipeline in sorted(store['pipelines'], key=lambda item: item['name']):
                mine = sorted([run for run in runs if run['pipeline'] == pipeline['name'] and contains(run['sourceCommit'])], key=lambda run: run.get('createdAt') or '')
                pending = pipeline.get('pendingSourceCommit') and contains(pipeline['pendingSourceCommit'])
                if not mine and not pending:
                    if show_all:
                        print('  %-28s no run contains it (not in its watch paths, or older than --hours %g)' % (pipeline['name'], hours))
                    continue
                any_run = True
                print('  %s  [controller %s]' % (pipeline['name'], label))
                if pending:
                    print('    NEXT: commit %s is waiting for admission: %s' % (short(pipeline['pendingSourceCommit']), pipeline.get('admissionWaitReason') or pipeline.get('waitReason') or 'no reason recorded'))
                # The run built from the commit itself, the first runs that contained it, and the newest.
                exact = [run for run in mine if run['sourceCommit'] == sha]
                later = [run for run in mine if run['sourceCommit'] != sha]
                shown = mine if show_all else sorted({run['id']: run for run in exact[-3:] + later[:2] + later[-2:]}.values(), key=lambda run: run.get('createdAt') or '')
                if len(shown) < len(mine):
                    print('    (%d of %d runs shown; --all lists every run)' % (len(shown), len(mine)))
                for run in shown:
                    deployment = run.get('deployment')
                    print('    run %s @%s %s created %s%s%s' % (short(run['id'])[:8], short(run['sourceCommit']), run['status'], clock(run.get('createdAt')),
                        ' closed ' + clock(run['completedAt']) if run.get('completedAt') else '',
                        ' (deploy %s to %s)' % (deployment.get('origin'), deployment.get('stage')) if deployment else ''))
                    for command in run['commands']:
                        if command['status'] == 'pending' and not command.get('wait') and not command['attempts']:
                            continue
                        if command['status'] == 'skipped' and not show_all:
                            continue
                        timing = '%s-%s %s' % (clock(command.get('startedAt')), clock(command.get('completedAt')), minutes(command.get('startedAt'), command.get('completedAt'))) if command.get('startedAt') else ''
                        note = command.get('error') or command.get('wait') or ''
                        print('      %-38s %-10s %s%s%s' % (command['id'], command['status'], timing, ' attempt %d' % command['attempts'] if command['attempts'] > 1 else '', '  | ' + str(note)[:150] if note else ''))
                    if run['status'] not in TERMINAL:
                        blocking = [command for command in run['commands'] if command['status'] not in TERMINAL]
                        running = [command for command in blocking if command['status'] == 'running']
                        waiting = [command for command in blocking if command.get('wait')]
                        if running:
                            print('      WAITING ON: %s running for %s' % (', '.join(command['id'] for command in running), minutes(running[0].get('startedAt'), None)))
                        elif waiting:
                            print('      WAITING ON: %s: %s' % (waiting[0]['id'], str(waiting[0]['wait'])[:200]))
                        elif run.get('waitReason'):
                            print('      WAITING ON: %s' % str(run['waitReason'])[:200])
    if not any_run:
        print('  no pipeline run contains it in the last %g h on any reachable controller' % hours)
    print()
    print('STEPS EXECUTED PER DEVICE (for sources containing the commit)')
    for label, host, data, error in probes:
        if not data:
            continue
        steps = sorted([step for step in data['steps'] if contains(step['sourceCommit'])], key=lambda step: step.get('startedAt') or '')
        for step in (steps if show_all else steps[-12:]):
            print('  %-12s %-16s %-28s @%s %-10s %s-%s %s' % (label, step.get('package') or '', step['script'], short(step['sourceCommit']), step['status'],
                clock(step.get('startedAt')), clock(step.get('completedAt')), minutes(step.get('startedAt'), step.get('completedAt')) if step.get('startedAt') else ''))
    print()
    print('EMPLOYEES (Staging app on each device)')
    for label, host, data, error in probes:
        if not data:
            print('  %-12s unreachable from here (%s)' % (label, error or 'no answer'))
            continue
        if not data['installs']:
            print('  %-12s no Staging app' % label)
        for install in data['installs']:
            has = contains(install.get('sourceCommit'))
            state = 'HAS IT' if has else 'unknown (its build commit is not in this checkout)' if has is None else 'does NOT have it'
            line = '  %-12s %s: runs %s @%s since %s%s' % (label, state, install.get('version'), short(install.get('sourceCommit')), install.get('since'),
                '' if install.get('running', True) else ' (app is NOT running)')
            print(line)
            pending = install.get('pending')
            if pending:
                staged = contains(pending.get('sourceCommit'))
                print('  %-12s   downloaded %s @%s at %s (%s); restart waiting for: %s%s' % ('', pending.get('version'), short(pending.get('sourceCommit')), pending.get('stagedAt'),
                    'contains the commit' if staged else 'does not contain it' if staged is False else 'unknown',
                    pending.get('waitingFor') or 'next launch', ' since ' + str(pending['waitingSince']) if pending.get('waitingSince') else ''))
    return 0


if __name__ == '__main__':
    if len(sys.argv) >= 2 and sys.argv[1] == '--probe':
        probe(float(sys.argv[2]) if len(sys.argv) > 2 else 12.0)
    else:
        sys.exit(main(sys.argv[1:]))
