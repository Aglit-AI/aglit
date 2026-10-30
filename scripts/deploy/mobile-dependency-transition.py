#!/usr/bin/env python3
"""Read-only native admission for the original mobile package manager owner."""
import hashlib
import json
import os
import pwd
import re
from pathlib import Path
import runpy
import sys

sys.dont_write_bytecode = True


PHASE = 'bootstrap'
REFUSALS = {'Original Darwin mobile owner required': 'platform-context', 'Bounded mobile admission required': 'request-bounds', 'Closed source admission required': 'request-shape', 'Original source and native ABI required': 'source-abi', 'Original mobile helper source required': 'source-root', 'Original mobile ancestry changed account': 'ancestry-account', 'Original native mobile build caller required': 'mobile-caller', 'Original heavy owner occurrence required': 'heavy-owner', 'Original inner mobile caller must be under its heavy owner': 'mobile-inner', 'Only the original matching waiting mobile outer caller is admitted': 'mobile-outer', 'Original mobile caller native working directory changed': 'caller-cwd', 'Original heavy invocation namespace required': 'lease-namespace', 'Original mobile lease changed': 'lease-fields', 'Closed frozen source control required': 'control-shape', 'Original authored source input required': 'control-path', 'Frozen source bytes changed': 'control-bytes', 'Original heavy wrapper source differs': 'wrapper-bytes', 'Original build HEAD differs': 'source-head', 'Original PackageCD selector missing': 'config-selector', 'Original PackageCD source selector differs': 'config-fields', 'Original configured target/ABI source required': 'config-target', 'Unique original PackageCD target required': 'config-unique', 'Original mobile ancestry changed': 'ancestry-recheck', 'Original target selector changed': 'config-recheck', 'Frozen mobile source changed': 'source-recheck', 'Original heavy owner changed': 'lease-recheck'}


REFUSALS.update({code: code for code in ['lease-owned-namespace', 'lease-owned-volume', 'lease-owned-parent', 'lease-owned-file', 'lease-owned-mode', 'lease-owned-open', 'lease-owned-bytes', 'lease-owned-schema']})


class AdmissionRefused(RuntimeError):
    def __init__(self, message):
        self.code = REFUSALS.get(message, 'predicate-refused')
        super().__init__('Original mobile admission refused')


def need(ok, message):
    if not ok:
        raise AdmissionRefused(message)


def main():
    global PHASE
    need(sys.platform == 'darwin' and not sys.flags.optimize and os.getuid() == os.geteuid(),
         'Original Darwin mobile owner required')
    raw = sys.stdin.buffer.read(65537)
    need(0 < len(raw) <= 65536, 'Bounded mobile admission required')
    request = json.loads(raw)
    need(set(request) == {'root', 'abi', 'source', 'inputs'}, 'Closed source admission required')
    need(isinstance(request['source'], str) and re.fullmatch('[a-f0-9]{40}', request['source'])
         and isinstance(request['abi'], str) and re.fullmatch(r'darwin-(?:arm64|x64)-node[1-9][0-9]*', request['abi']),
         'Original source and native ABI required')
    root = Path(request['root'])
    need(root.is_absolute() and root.resolve() == root and Path(__file__).resolve() ==
         root / 'scripts/deploy/mobile-dependency-transition.py', 'Original mobile helper source required')
    core = runpy.run_path(str(root / 'scripts/deploy/package-output-native-custody.py'), run_name='mobile_transition_observer')
    PHASE = 'ancestry'
    rows = []
    pid = os.getppid()
    for _ in range(32):
        argv, native = core['original_argv'](pid)
        need(native['uid'] == os.getuid(), 'Original mobile ancestry changed account')
        rows.append({'argv': argv, 'native': native})
        pid = native['ppid']
        if pid <= 1:
            break
    else:
        raise RuntimeError('Bounded mobile ancestry unavailable')
    PHASE = 'mobile-caller'
    mobile = [r for r in rows if len(r['argv']) == 4 and r['argv'][1] in
              ('scripts/package-commands.cjs', str(root / 'packages/mobile-app/scripts/package-commands.cjs'))
              and r['argv'][2] == 'build' and r['argv'][3] in ('--ios', '--android')]
    need(1 <= len(mobile) <= 2, 'Original native mobile build caller required')
    heavy_pid = int(os.environ.get('AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID', '0'))
    heavy = [r for r in rows if r['native']['pid'] == heavy_pid and len(r['argv']) > 2
             and Path(r['argv'][1]).name == 'with-heavy-deploy-lease.js']
    need(len(heavy) == 1, 'Original heavy owner occurrence required')
    need(rows.index(mobile[0]) < rows.index(heavy[0]), 'Original inner mobile caller must be under its heavy owner')
    if len(mobile) == 2:
        need(rows.index(mobile[1]) > rows.index(heavy[0]) and mobile[0]['argv'][2:] == mobile[1]['argv'][2:]
             and mobile[0]['argv'][1] == str(root / 'packages/mobile-app/scripts/package-commands.cjs'),
             'Only the original matching waiting mobile outer caller is admitted')
    for caller in mobile:
        cwd = core['capture'](['/usr/sbin/lsof', '-a', '-p', str(caller['native']['pid']), '-d', 'cwd', '-Fpfn'], 10, 4096)
        need(cwd.returncode == 0 and not cwd.stderr and cwd.stdout.decode().splitlines() ==
             ['p' + str(caller['native']['pid']), 'fcwd', 'n' + str(root / 'packages/mobile-app')],
             'Original mobile caller native working directory changed')
    PHASE = 'heavy-lease'
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    lease_root = Path(os.environ.get('AGLIT_HEAVY_DEPLOY_LOCK_ROOT', ''))
    relative = lease_root.relative_to(home / '.aglit-ai/deploy/aglit-ai/.deploy-locks')
    need(lease_root.is_absolute() and lease_root.resolve() == lease_root and
         (str(relative) == '.' or len(relative.parts) == 2 and relative.parts[0] in ('build-invocations', 'pipeline-builds')
          and re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', relative.parts[1])),
         'Original heavy invocation namespace required')
    lease_file = lease_root / 'build.lease/owner.json'
    reader = runpy.run_path(str(root / 'scripts/deploy/package-dependency-heavy-lease.py'),
                            run_name='mobile_owned_heavy_control')['OwnedHeavyLease'](core, root, lease_file, need)
    lease_raw, lease = reader.read()
    need(set(lease) == {'pid', 'label', 'family', 'hostname', 'cwd', 'startedAt', 'heartbeatAt'}
         and lease['pid'] == heavy_pid and lease['family'] == 'build' and lease['hostname'] == os.uname().nodename,
         'Original mobile lease changed')
    PHASE = 'input-source'
    controls = []
    for row in request['inputs']:
        need(set(row) == {'path', 'sha256', 'native'}, 'Closed frozen source control required')
        p = Path(row['path'])
        p.relative_to(root)
        need(p.resolve() == p and not p.is_symlink(), 'Original authored source input required')
        # Source bytes are checked against the actual original HEAD as well as
        # the caller's held observation; IDs/environment alone grant nothing.
        value = core['capture'](['/usr/bin/git', '--no-optional-locks', '-C', str(root),
                                 'show', request['source'] + ':' + str(p.relative_to(root))], 15, 32 * 1024**2)
        need(value.returncode == 0 and not value.stderr and hashlib.sha256(value.stdout).hexdigest() == row['sha256']
             and hashlib.sha256(p.read_bytes()).hexdigest() == row['sha256'], 'Frozen source bytes changed')
        controls.append([str(p), row['sha256']])
    need(hashlib.sha256(Path(heavy[0]['argv'][1]).read_bytes()).hexdigest() ==
         dict(controls)[str(root / 'scripts/deploy/with-heavy-deploy-lease.js')],
         'Original heavy wrapper source differs')
    head = core['capture'](['/usr/bin/git', '--no-optional-locks', '-C', str(root), 'rev-parse', 'HEAD'], 10, 4096)
    need(head.returncode == 0 and not head.stderr and head.stdout.decode().strip() == request['source'],
         'Original build HEAD differs')
    PHASE = 'config'
    configs = []
    config_controls = {}
    for row in rows:
        argv = row['argv']
        if len(argv) < 4 or not argv[1].endswith('/packages/pipeline-app/scripts/package-cd.cjs') or '--config' not in argv:
            continue
        i = argv.index('--config')
        need(i + 1 < len(argv), 'Original PackageCD selector missing')
        filename = Path(argv[i + 1])
        data, config = core['held_record'](filename, 262144)
        config_controls[str(filename)] = data
        need(config.get('stateDirectory') == os.environ.get('AGLIT_PACKAGE_CD_STATE_DIRECTORY')
             and isinstance(config.get('targets'), list) and 0 < len(config['targets']) <= 32,
             'Original PackageCD source selector differs')
        candidates = [t for t in config['targets'] if t.get('package') == 'packages/mobile-app'
                      and t.get('platform', 'darwin') == 'darwin']
        direct = [t for t in candidates if t.get('directory') == str(root)]
        if not direct:
            _, source_owner = core['held_record'](root.parent / 'source-owner.json', 65536)
            direct = [t for t in candidates if source_owner.get('kind') == 'aglit-pipeline-reusable-source-v1'
                      and source_owner.get('version') == 1 and source_owner.get('directory') == str(root)
                      and source_owner.get('sourceCommit') == request['source']
                      and source_owner.get('owner') == 'package-cd:' + t['id']
                      and root == Path(config['stateDirectory']) / 'build-cache' / t['id'] / 'builds'
                      / request['abi'] / 'reusable-v1/source']
        need(len(direct) == 1, 'Original configured target/ABI source required')
        configs.append({'path': str(filename), 'sha256': hashlib.sha256(data).hexdigest(), 'target': direct[0]['id']})
    need(configs and len({(c['path'], c['sha256'], c['target']) for c in configs}) == 1,
         'Unique original PackageCD target required')
    PHASE = 'native-readers'
    paths = [str(root / 'node_modules')] + [str(root / p / 'node_modules') for p in
             ('packages/crypto', 'packages/mobile-app', 'packages/public-api-client', 'packages/types')]
    # No broad ancestor exemption: none of these package command argv paths
    # needs a module path. Every native open/mapped/cwd or argv reader blocks.
    core['native_closed'](paths)
    PHASE = 'recheck'
    for row in rows:
        need(core['occurrence'](row['native']['pid']) == row['native'], 'Original mobile ancestry changed')
    for filename, original in config_controls.items():
        need(core['held_record'](filename, 262144)[0] == original, 'Original target selector changed')
    for filename, expected in controls:
        need(hashlib.sha256(Path(filename).read_bytes()).hexdigest() == expected, 'Frozen mobile source changed')
    latest_lease = reader.read()[1]
    need({k: v for k, v in latest_lease.items() if k != 'heartbeatAt'} ==
         {k: v for k, v in lease.items() if k != 'heartbeatAt'},
         'Original heavy owner changed')
    need(core['occurrence'](heavy_pid) == heavy[0]['native'], 'Original heavy owner changed')
    print(json.dumps({'kind': 'aglit-mobile-dependency-transition-admission-v1', 'version': 1,
                      'sourceRoot': str(root), 'sourceCommit': request['source'], 'abi': request['abi'],
                      'target': configs[0], 'mobileOwner': mobile[0]['native'], 'heavyOwner': heavy[0]['native'],
                      'inputsSha256': hashlib.sha256(json.dumps(controls, separators=(',', ':')).encode()).hexdigest(),
                      'nativeReadersClosed': True, 'sourceRetirementAuthorized': False}, separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Only fixed source-owned enum values leave this boundary. Never emit
        # exception text, inputs, argv, environment, process or file contents.
        diagnostic = {'kind': 'aglit-mobile-dependency-admission-refusal-v1', 'version': 1,
                      'phase': PHASE, 'code': error.code if isinstance(error, AdmissionRefused)
                      else 'observation-unavailable'}
        sys.stderr.write(json.dumps(diagnostic, separators=(',', ':')) + '\n')
        sys.exit(1)
