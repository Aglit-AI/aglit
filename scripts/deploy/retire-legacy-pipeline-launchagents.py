#!/usr/bin/env python3
"""Archive four obsolete Agle selectors without restarting serving listeners."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import stat
import subprocess
import sys
import time

HOME = Path('/Users/admin')
AGENTS = HOME / 'Library/LaunchAgents'
STATE = HOME / '.aglit-ai/pipeline'
BACKUP = 'ai.aglit.pipeline.build.pre-candidate-fix.plist'
BOOTSTRAPS = ['ai.aglit.pipeline.public-bootstrap-' + sha + '.plist'
              for sha in ['224748b', '322f570', '64be6ac']]
SERVING = ['build', 'commands', 'inventory', 'proxy', 'resources']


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


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def run(args):
    r = subprocess.run(args, capture_output=True, text=True, timeout=10)
    require(r.returncode == 0 and not r.stderr.strip(), 'Native selector evidence unavailable')
    return r.stdout


def file(path):
    s = path.lstat()
    require(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid() and s.st_nlink == 1
            and not s.st_mode & 0o022 and s.st_size <= 262144 and path.resolve() == path,
            'Original owned selector/configuration file required')
    data = path.read_bytes()
    after = path.lstat()
    stamp = lambda x: [x.st_dev, x.st_ino, x.st_size, x.st_mtime_ns, x.st_ctime_ns, x.st_mode]
    require(stamp(s) == stamp(after), 'Original selector/configuration changed')
    return {'identity': stamp(s), 'sha256': hashlib.sha256(data).hexdigest()}, data


def native(label):
    require(re.fullmatch(r'ai\.aglit\.pipeline\.[a-z0-9.-]+', label), 'Original Pipeline label required')
    output = run(['/bin/launchctl', 'print', 'gui/501/' + label])
    def one(key, required=True):
        values = re.findall(r'^\t' + re.escape(key) + r' = (.*)$', output, re.M)
        require(len(values) == 1 if required else len(values) <= 1, 'Ambiguous native selector state')
        return values[0] if values else None
    return {'path': one('path'), 'state': one('state'), 'pid': one('pid', False),
            'runs': one('runs'), 'lastExit': one('last exit code', False)}


def serving():
    result = {}
    for kind in SERVING:
        label = 'ai.aglit.pipeline.' + kind
        path = AGENTS / (label + '.plist')
        stamp, data = file(path)
        value = plistlib.loads(data)
        n = native(label)
        require(value['Label'] == label and n['path'] == str(path)
                and n['state'] == 'running' and n['pid'] and n['pid'].isdigit(),
                'Current serving Pipeline selector must remain running')
        birth = run(['/bin/ps', '-p', n['pid'], '-o', 'lstart=']).strip()
        require(birth, 'Current serving native occurrence unavailable')
        result[kind] = {'file': stamp, 'pid': n['pid'], 'birth': birth}
    return result


def candidate(name):
    stamp, data = file(AGENTS / name)
    d = plistlib.loads(data)
    if name == BACKUP:
        require(d['Label'] == 'ai.aglit.pipeline.build' and d.get('RunAtLoad') is True
                and d.get('KeepAlive') is True and d['ProgramArguments'][1] == str(
                    STATE / 'releases/8dec02a820843dd93643368349e4a8e761eb349c/pipeline-runner.cjs'),
                'Exact legacy duplicate listener backup required')
        n = native(d['Label'])
        require(n['path'] == str(AGENTS / 'ai.aglit.pipeline.build.plist')
                and n['state'] == 'running', 'Duplicate backup must not own the serving job')
        return {'file': stamp, 'label': d['Label'], 'kind': 'duplicate-backup'}
    require(name in BOOTSTRAPS, 'Only the three original emergency bootstrap jobs may retire')
    label = name[:-6]
    sha = label.rsplit('-', 1)[1]
    args = d.get('ProgramArguments', [])
    root = HOME / ('.aglit-ai/builds/pipeline-resource-bootstrap-' + sha + '-20261013/source')
    require(d.get('Label') == label and d.get('RunAtLoad') is True and d.get('KeepAlive') is False
            and not d.get('Disabled') and args == [str(HOME / '.hermes/node/bin/node'),
                str(root / 'scripts/deploy/with-heavy-deploy-lease.js'), '--label',
                'sev0-public-bootstrap-' + sha, '--wait-ms', '7200000', '--',
                str(HOME / '.hermes/node/bin/node'), str(root / 'packages/desktop-app/scripts/deploy.js'),
                '--managed-rollout', '--managed-public-api-only', '--no-pull', '--no-bump', '--skip-checks']
            and not any(key in d for key in ['StartInterval', 'StartCalendarInterval', 'WatchPaths',
                'QueueDirectories', 'Sockets', 'MachServices', 'LaunchEvents', 'KeepAliveOtherJobEnabled']),
            'Exact stopped one-shot bootstrap policy required')
    n = native(label)
    require(n['path'] == str(AGENTS / name) and n['state'] == 'not running'
            and n['pid'] is None and n['runs'] == '1' and n['lastExit'] in ['0', '1'],
            'Bootstrap must have a terminal original native occurrence and no process')
    return {'file': stamp, 'label': label, 'kind': 'stopped-bootstrap', 'native': n}


def save(path, value):
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as out:
        json.dump(value, out, sort_keys=True)
        out.write('\n')
        out.flush()
        os.fsync(out.fileno())


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--apply', action='store_true')
    p.add_argument('--evidence-dir', required=True, type=Path)
    a = p.parse_args()
    require(sys.platform == 'darwin' and Path.home() == HOME and os.getuid() == 501
            and run(['/usr/sbin/sysctl', '-n', 'hw.model']).strip() == 'VirtualMac2,1',
            'Original Agle guest and admin profile required')
    evidence = a.evidence_dir
    require(evidence.is_absolute() and evidence.parent == STATE / 'legacy-launchagent-retention'
            and re.fullmatch(r'[a-z0-9-]{1,100}', evidence.name), 'Exact owning state evidence directory required')
    require(STATE.resolve() == STATE and STATE.is_dir() and STATE.stat().st_uid == os.getuid()
            and not STATE.stat().st_mode & 0o077, 'Original private Pipeline state required')
    evidence.parent.mkdir(mode=0o700, exist_ok=True)
    for q in [evidence.parent]:
        s = q.lstat()
        require(stat.S_ISDIR(s.st_mode) and q.resolve() == q and s.st_uid == os.getuid()
                and not s.st_mode & 0o077, 'Private canonical archive directory required')
    evidence.mkdir(mode=0o700, exist_ok=True)
    es = evidence.lstat()
    require(stat.S_ISDIR(es.st_mode) and evidence.resolve() == evidence and es.st_uid == os.getuid()
            and not es.st_mode & 0o077, 'Original private archive required')
    cfg, config_bytes = file(STATE / 'config.json')
    config = json.loads(config_bytes)
    connection = config.get('devices', {}).get('6274c588cc041450', {})
    require(connection.get('transport') == 'local'
            and connection.get('physicalHost') == 'allens-macbook-pro.' + tailnet_suffix()
            and connection.get('guestDns') == 'agle.' + tailnet_suffix()
            and config.get('stateDirectory') == str(STATE), 'Original Agle device/host configuration required')
    names = [BACKUP, *BOOTSTRAPS]
    plan = {'version': 1, 'codeSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            'configuration': cfg, 'serving': serving(), 'candidates': {n: candidate(n) for n in names}}
    path = evidence / 'plan.json'
    if not a.apply:
        save(path, plan)
        print(json.dumps({'action': 'would-archive-four-obsolete-selectors', 'plan': str(path),
                          'currentServingPids': {k: v['pid'] for k, v in plan['serving'].items()}}))
        return
    _, data = file(path)
    require(json.loads(data) == plan, 'Reviewed exact plan or native occurrence changed')
    save(evidence / 'intent.json', {'state': 'archiving', 'planSha256': hashlib.sha256(data).hexdigest(),
                                   'at': time.time()})
    rows = []
    for name in names:
        require(serving() == plan['serving'] and file(STATE / 'config.json')[0] == cfg
                and candidate(name) == plan['candidates'][name], 'Fresh serving or legacy selector guard changed')
        item = plan['candidates'][name]
        if item['kind'] == 'stopped-bootstrap':
            run(['/bin/launchctl', 'bootout', 'gui/501/' + item['label']])
            r = subprocess.run(['/bin/launchctl', 'print', 'gui/501/' + item['label']],
                               capture_output=True, text=True, timeout=10)
            require(r.returncode != 0 and 'Could not find service' in r.stderr,
                    'Original stopped job unload unconfirmed; preserve its file')
        require(file(AGENTS / name)[0] == item['file'] and not (evidence / name).exists(),
                'Exact original selector changed or archive already exists')
        os.rename(AGENTS / name, evidence / name)
        require(file(evidence / name)[0]['sha256'] == item['file']['sha256'], 'Archived selector bytes changed')
        for directory in [AGENTS, evidence]:
            fd = os.open(directory, os.O_RDONLY)
            try: os.fsync(fd)
            finally: os.close(fd)
        rows.append({'name': name, 'kind': item['kind'], 'sha256': item['file']['sha256']})
        save(evidence / (name + '.receipt.json'), rows[-1])
    require(serving() == plan['serving'] and file(STATE / 'config.json')[0] == cfg,
            'Current serving listeners/configuration changed during migration')
    save(evidence / 'receipt.json', {'state': 'completed', 'at': time.time(), 'rows': rows,
                                    'servingPidsUnchanged': True, 'configurationUnchanged': True})
    print(json.dumps({'state': 'completed', 'archivedSelectors': len(rows),
                      'stoppedObsoleteJobsUnloaded': 3, 'servingPidsUnchanged': True, 'receipt': str(evidence / 'receipt.json')}))


if __name__ == '__main__':
    main()
