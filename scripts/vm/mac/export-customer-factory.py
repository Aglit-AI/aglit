#!/usr/bin/env python3
"""Export one stopped, genuinely offline-installed v3 factory; never boot it."""
import base64
import ctypes
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import pwd
import re
import selectors
import signal
import stat
import subprocess
import sys
import threading
import time
import uuid

sys.dont_write_bytecode = True
from customer_shared_admin_native import (HERE, REPO, SOURCES, STANDALONE_RECEIPT,
    POLICY, guards, require, sha, parse, validate, public_bytes, source_closure,
    admit_bundle, new_file)

SCHEMA = HERE / 'customer-factory-export.schema.json'
NATIVE = HERE / 'customer-factory-export-native.cjs'
RAW_FLOOR = 32 * 1024 ** 3
ARCHIVE_LIMIT = 64 * 1024 ** 3
STAGE = 'input'
# Exact shared-admin-v1 policy installed by the source-bound v3 offline installer.
# The reused legacy guard context retains its original AllowUsers aglit policy.
SHARED_ADMIN_SSH_POLICY = ("HostKey /etc/ssh/ssh_host_ed25519_key\nAllowUsers admin\nAuthenticationMethods publickey\n"
                         "PubkeyAuthentication yes\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin no\n"
                         "PermitUserEnvironment no\nPermitUserRC no\nAllowAgentForwarding no\nX11Forwarding no\n"
                         "Subsystem sftp /usr/libexec/sftp-server\n").encode()


def record(ctx, custody, file, expected, maximum=65536, root=False):
    fd = custody.hold(file, maximum=maximum)
    info = os.fstat(fd)
    require(info.st_uid == (0 if root else custody.owner) and
            stat.S_IMODE(info.st_mode) in ((0o444, 0o644) if root else (0o600,)), 'custody')
    raw = ctx['read'](fd, maximum)
    require(sha(raw) == expected, 'source')
    return raw, parse(raw)


def preparation(ctx, custody, factory, input, birth, prepared, offline_scope):
    # Re-admit the existing preparation proof after the one root-owned offline
    # scope was added. The original pristine-only guard intentionally rejects
    # that scope; none of its original receipt meanings are reinterpreted here.
    keys = {'kind', 'toolingSourceCommit', 'tartVersion', 'distributionEligible', 'blockers', 'operatorPrerequisite',
            'state', 'vmName', 'appleRestoreSha256', 'tartExecutableSha256', 'restoreStagingSha256',
            'customerCloneProven', 'credentialRotationProven', 'sshHostKeyRotationProven', 'capacity'}
    current_v3 = birth.get('kind') == 'aglit-customer-mac-factory-preparation-v3'
    current_v4 = birth.get('kind') == 'aglit-customer-mac-factory-preparation-v4'
    family = 'aglit-customer-mac-factory-preparation-v4' if current_v4 else 'aglit-customer-mac-factory-preparation-v3' if current_v3 else 'aglit-customer-mac-factory-preparation-v2'
    staging_rule = 'importantStagingV4' if current_v4 else 'importantStagingV3' if current_v3 else 'importantStaging'
    preparation_floor = 16 * 1024 ** 3 if current_v4 else 28 * 1024 ** 3 if current_v3 else RAW_FLOOR
    require(set(birth) == set(prepared) == keys and
            all(birth[key] == prepared[key] for key in keys - {'state', 'capacity'}) and
            birth['kind'] == family and birth['state'] == 'pending' and
            prepared['state'] == 'created-for-operator-setup' and birth['tartVersion'] == '2.32.1' and
            birth['blockers'] == ['reviewed-first-boot-rotation-worker', 'clean-image-security-audit', 'independent-fresh-clone-rotation-proof'] and
            type(birth['operatorPrerequisite']) is str and 0 < len(birth['operatorPrerequisite']) <= 512 and
            all(birth[key] is False for key in ('distributionEligible', 'customerCloneProven', 'credentialRotationProven', 'sshHostKeyRotationProven')), 'source')
    commits = (birth['toolingSourceCommit'], input['toolingSourceCommit'])
    ctx['source_snapshots'](custody, commits, ctx['PREPARATION_SOURCES'])
    ctx['repo_source_snapshots'](custody, commits, ctx['PREPARATION_V2_IMPORTS'])
    if current_v3:
        ctx['repo_source_snapshots'](custody, commits, ctx['PREPARATION_V3_IMPORTS'])
    if current_v4:
        ctx['repo_source_snapshots'](custody, commits, ctx['PREPARATION_V4_IMPORTS'])
    raw, staging = ctx['preparation_record'](custody, factory / 'restore-staging.json', staging_rule)
    require(sha(raw) == birth['restoreStagingSha256'] and staging['toolingSourceCommit'] == birth['toolingSourceCommit'] and
            staging['appleRestoreSha256'] == birth['appleRestoreSha256'], 'source')
    rules = parse(ctx['read'](custody.hold(ctx['PREPARATION_SCHEMA'], maximum=65536), 65536))
    for item in (birth['capacity'], staging['capacity'], prepared['capacity']):
        ctx['closed_record'](item, rules['$defs'][staging_rule]['properties']['capacity'])
        require(item['requiredImportantBytes'] == 64 * 1024 ** 3 and item['observedImportantBytes'] >= 64 * 1024 ** 3 and
                item['rawFloorBytes'] == preparation_floor and item['observedRawBytes'] >= preparation_floor and
                item['restoreHelper'] == birth['capacity']['restoreHelper'], 'source')
    compiler_directory = factory / staging['localPreparationDirectory']
    folder = custody.hold(compiler_directory, directory=True)
    require(os.fstat(folder).st_uid == custody.owner and stat.S_IMODE(os.fstat(folder).st_mode) == 0o700 and
            set(os.listdir(compiler_directory)) == {'clone-customer-restore', 'compiler.json'} and
            set(os.listdir(factory)) == {'factory-birth.json', 'factory-preparation.json', 'tart-home', 'restore-staging.json',
                                        compiler_directory.name, offline_scope.name}, 'pristine')
    raw_compiler, compiler = ctx['preparation_record'](custody, compiler_directory / 'compiler.json', 'compiler')
    source = ctx['read'](custody.hold(HERE / 'clone-customer-restore.c', maximum=65536), 65536)
    helper = custody.hold(compiler_directory / 'clone-customer-restore', maximum=1048576)
    info = os.fstat(helper)
    require(sha(raw_compiler) == staging['compilerReceiptSha256'] and compiler['toolingSourceCommit'] == birth['toolingSourceCommit'] and
            compiler['cloneSourceSha256'] == staging['cloneSourceSha256'] == sha(source) and compiler['cloneSourceBytes'] == len(source) and
            compiler['cloneHelperSha256'] == staging['cloneHelperSha256'] == ctx['digest'](helper) and compiler['cloneHelperBytes'] == info.st_size and
            info.st_uid == custody.owner and stat.S_IMODE(info.st_mode) == 0o700, 'source')


def owned_command(ctx, args, seconds, env=None, maximum=1048576):
    # A new session contains only this producer's exact child/descendants. Native
    # admission can spawn codesign/plutil; settle that owned group on abort too.
    child = subprocess.Popen([str(item) for item in args], cwd=REPO, env=env or ctx['ENV'],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, close_fds=True, start_new_session=True)
    poll = selectors.DefaultSelector()
    poll.register(child.stdout, selectors.EVENT_READ)
    poll.register(child.stderr, selectors.EVENT_READ)
    output, total = bytearray(), 0
    try:
        end = time.monotonic() + seconds
        while poll.get_map() or child.poll() is None:
            ctx['interrupted']()
            require(os.getppid() == ctx['SUPERVISOR'] and time.monotonic() < end, 'supervision')
            for key, _ in poll.select(0.1):
                chunk = os.read(key.fd, 4096)
                if not chunk:
                    poll.unregister(key.fileobj)
                    continue
                total += len(chunk)
                require(total <= maximum, 'output-limit')
                if key.fileobj is child.stdout:
                    output.extend(chunk)
        require(child.wait(timeout=1) == 0, 'native-exit')
        return bytes(output)
    finally:
        poll.close()
        # Kill only the new session even if the leader exited while one of its
        # native admission children still holds a pipe. Never signal another VM.
        def group_exists():
            child.poll()  # Reap the leader before observing its process group.
            try:
                os.killpg(child.pid, 0)
                return True
            except ProcessLookupError:
                return False

        def settle(seconds):
            until = time.monotonic() + seconds
            while group_exists() and time.monotonic() < until:
                time.sleep(0.05)
            return not group_exists() and child.poll() is not None

        try:
            if group_exists():
                try:
                    os.killpg(child.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
            if not settle(2):
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                require(settle(5), 'cleanup')
        finally:
            child.stdout.close()
            child.stderr.close()


class RawWatch:
    def __init__(self, ctx, destination):
        self.ctx, self.destination = ctx, destination
        self.before = ctx['full_stamp'](os.stat(destination))
        self.done, self.error, self.archive = threading.Event(), None, None
        self.thread = threading.Thread(target=self.run, name='owned-factory-export-capacity')

    def sample(self):
        require(self.ctx['full_stamp'](os.lstat(self.destination)) == self.before and
                os.path.realpath(self.destination) == str(self.destination), 'custody')
        space = os.statvfs(self.destination)
        value = space.f_bavail * space.f_frsize
        require(value >= RAW_FLOOR, 'capacity')
        if self.archive is not None and os.path.lexists(self.archive):
            info = os.lstat(self.archive)
            require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and info.st_nlink == 1 and
                    stat.S_IMODE(info.st_mode) == 0o600 and info.st_size <= ARCHIVE_LIMIT, 'capacity')
        return value

    def run(self):
        while not self.done.wait(1):
            try:
                self.sample()
            except Exception as error:
                self.error = error
                self.ctx['abort'](None, None)
                return

    def start(self):
        self.sample()
        self.thread.start()

    def finish(self):
        self.done.set()
        if self.thread.ident is not None:
            self.thread.join(3)
        require(not self.thread.is_alive(), 'cleanup')
        if self.error is not None:
            raise self.error
        return self.sample()


def exclusive_move(source_directory, destination_directory, name):
    # APFS same-volume atomic no-replace admission, never os.rename overwrite.
    native = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True)
    rename = native.renameatx_np
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(source_directory, b'factory.tvm', destination_directory, name.encode(), 4) != 0:  # RENAME_EXCL
        raise OSError(ctypes.get_errno(), 'exclusive archive admission failed')


def run(argv):
    global STAGE
    require(len(argv) in (2, 3) and argv[0] == '--input' and (len(argv) == 2 or argv[2] == '--export'), 'schema')
    require(platform.system() == 'Darwin' and platform.machine() == 'arm64' and os.getuid() == os.geteuid() >= 501, 'platform')
    ctx = guards(7200)
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, ctx['abort'])
    custody, watcher = ctx['Custody'](os.getuid()), None
    try:
        input_file = Path(argv[1])
        input_fd = custody.hold(input_file, maximum=16384)
        require(os.fstat(input_fd).st_uid == custody.owner and stat.S_IMODE(os.fstat(input_fd).st_mode) == 0o600, 'custody')
        raw_input = ctx['read'](input_fd, 16384)
        input = parse(raw_input)
        validate(input, parse(public_bytes(SCHEMA)))
        for key in ('factoryDirectory', 'preparationInput', 'offlineReceipt', 'nativeBundleDirectory', 'candidateDirectory'):
            require(os.path.normpath(input[key]) == input[key], 'schema')
        root = Path(pwd.getpwuid(custody.owner).pw_dir) / '.aglit-ai/pipelines/artifacts'
        factory, candidate = Path(input['factoryDirectory']), Path(input['candidateDirectory'])
        require(factory.parent == candidate.parent == root and factory != candidate and
                re.fullmatch(r'customer-mac-factory-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}', factory.name) and
                re.fullmatch(r'customer-factory-qualification-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}', candidate.name), 'custody')
        for directory in (root, factory, candidate):
            fd = custody.hold(directory, directory=True)
            require(os.fstat(fd).st_uid == custody.owner and stat.S_IMODE(os.fstat(fd).st_mode) == 0o700, 'custody')
        require(set(os.listdir(candidate)) == {'native-inputs', 'tart.app'}, 'pristine')
        STAGE = 'source-and-supervision'
        ctx['queues'](custody, custody.owner)
        require(os.environ.get('AGLIT_LOW_RESOURCE_NICE') == '19' and os.getpriority(os.PRIO_PROCESS, 0) == 19, 'queue')
        model = ctx['command'](['/usr/sbin/sysctl', '-n', 'hw.model']).strip().decode('ascii')
        require(re.fullmatch(r'(?:Mac(?:Book(?:Air|Pro)?|mini|Pro|Studio)?|iMac)[0-9]+,[0-9]+', model), 'platform')
        # All imported executable/contract bytes are held and equal the frozen
        # source before any Node helper or Tart process is invoked.
        extras = ['scripts/vm/mac/' + name for name in (Path(__file__).name, SCHEMA.name, NATIVE.name,
            'install-customer-factory-offline.py', 'install-customer-factory-shared-admin-offline.py',
            'customer-factory-shared-admin-offline.schema.json', 'customer-factory-input.schema.json',
            *ctx['PREPARATION_SOURCES'])] + list(ctx['PREPARATION_V2_IMPORTS']) + list(ctx.get('PREPARATION_V3_IMPORTS', ())) + list(ctx.get('PREPARATION_V4_IMPORTS', ())) + [
            'scripts/vm/mac/customer-factory-qualification/archive-clone-channel-compile.schema.json',
            'scripts/vm/mac/customer-factory-qualification/identify-recovery/build-input.schema.json']
        source_closure(ctx, custody, input['toolingSourceCommit'], list(dict.fromkeys(extras)))
        node = Path(os.fsdecode(ctx['command'](['/bin/ps', '-p', os.environ['AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID'], '-o', 'args=']).split()[0]))
        require(node.is_absolute() and node.name == 'node', 'queue')
        custody.hold(node, maximum=256 * 1024 ** 2)
        prep_raw, prep = record(ctx, custody, Path(input['preparationInput']), input['preparationInputSha256'])
        prep_schemas = {'aglit-customer-mac-factory-input-v2': 'customer-factory-input.schema.json',
                        'aglit-customer-mac-factory-input-v3': 'customer-factory-input-v3.schema.json',
                        'aglit-customer-mac-factory-input-v4': 'customer-factory-input-v4.schema.json'}
        require(prep.get('kind') in prep_schemas, 'schema')
        prep_schema = prep_schemas[prep['kind']]
        validate(prep, parse(public_bytes(HERE / prep_schema)))
        require(prep['outputDirectory'] == str(factory), 'source')
        _, birth = record(ctx, custody, factory / 'factory-birth.json', input['factoryBirthSha256'])
        _, prepared = record(ctx, custody, factory / 'factory-preparation.json', input['factoryPreparationSha256'])
        receipt_raw, offline = record(ctx, custody, Path(input['offlineReceipt']), input['offlineReceiptSha256'], root=True)
        validate(offline, parse(public_bytes(HERE / 'customer-factory-shared-admin-offline.schema.json'))['$defs']['receipt'])
        scopes = [factory / name for name in os.listdir(factory) if re.fullmatch(r'offline-bootstrap-[0-9a-f-]{36}', name)]
        require(len(scopes) == 1, 'pristine')
        scope = scopes[0]
        scope_info = os.lstat(scope)
        # The genuine original receipt remains root0600 inside root0700 scope.
        # Its byte-preserving handoff is independently root-owned/read-only;
        # do not pretend the unprivileged producer can inspect that private leaf.
        require(scope_info.st_uid == 0 and stat.S_ISDIR(scope_info.st_mode) and
                stat.S_IMODE(scope_info.st_mode) == 0o700, 'custody')
        preparation(ctx, custody, factory, input, birth, prepared, scope)
        require(prep['kind'].removeprefix('aglit-customer-mac-factory-input-') ==
                birth['kind'].removeprefix('aglit-customer-mac-factory-preparation-') and
                prep['toolingSourceCommit'] == birth['toolingSourceCommit'] and
                prep['appleRestoreSha256'] == birth['appleRestoreSha256'] and prep['tartExecutableSha256'] == birth['tartExecutableSha256'] and
                prep['restoreHelper'] == birth['capacity']['restoreHelper'] and
                offline['factoryId'] == factory.name.removeprefix('customer-mac-factory-') and offline['vmName'] == prepared['vmName'], 'source')
        ctx['source_snapshots'](custody, (offline['toolingSourceCommit'], input['toolingSourceCommit']),
            ('install-customer-factory-shared-admin-offline.py', 'customer-factory-shared-admin-offline.schema.json',
             'customer_shared_admin_native.py', 'customer-shared-admin-native.schema.json'))
        STAGE = 'native-inputs'
        native_bundle = Path(input['nativeBundleDirectory'])
        require(native_bundle.parent.parent == root, 'custody')
        compilation, binaries = admit_bundle(ctx, custody, native_bundle, input['nativeCompilationManifestSha256'], input['workerSourceCommit'])
        native = candidate / 'native-inputs'
        custody.hold(native, directory=True)
        require(set(os.listdir(native)) == set(input['nativeInputs']), 'custody')
        for name, pin in input['nativeInputs'].items():
            fd = custody.hold(native / name, maximum=1048576)
            require(os.fstat(fd).st_uid == custody.owner and stat.S_IMODE(os.fstat(fd).st_mode) == 0o700 and
                    os.fstat(fd).st_size == pin['bytes'] and ctx['digest'](fd) == pin['sha256'], 'artifact')
            if name in ('customer-guest-desktop-observer', 'customer-mac-vnc-client'):
                require(sha(binaries[name]) == pin['sha256'], 'artifact')
        tart = candidate / 'tart.app/Contents/MacOS/tart'
        original_tart = Path(prep['tartApplication']) / 'Contents/MacOS/tart'
        for app, executable in ((Path(prep['tartApplication']), original_tart), (candidate / 'tart.app', tart)):
            custody.hold(app, directory=True)
            require(app.name == 'tart.app' and ctx['digest'](custody.hold(executable)) == prep['tartExecutableSha256'], 'artifact')
            ctx['command'](['/usr/bin/codesign', '--verify', '--deep', '--strict', '--all-architectures', '-R', ctx['TART'], str(app)])
            ctx['command'](['/usr/sbin/spctl', '--assess', '--type', 'execute', str(app)])
        require(re.search(rb'(?:^|\s)2\.32\.1(?:\s|$)', ctx['command']([str(tart), '--version'])), 'artifact')
        # Preparation already consumed and fully verified the IPSW through the
        # signed restore helper. Its saved source/compiler/staging proof remains
        # mandatory; retaining or rereading a consumed download is not export
        # authority. The current candidate helper is admitted independently.
        require(prep['appleRestoreVerifierSha256'] == prep['restoreHelper']['sha256'], 'source')
        # The native companion independently admits normalized code, signature,
        # entitlement and startup Data volume before its ImportantUsage query.
        capacity = parse(owned_command(ctx, [node, NATIVE, '--capacity', input_file], 180))
        watcher = RawWatch(ctx, candidate)
        watcher.start()
        STAGE = 'stopped-factory'
        home, vm = factory / 'tart-home', prepared['vmName']
        custody.hold(home, directory=True)
        custody.hold(home / 'vms', directory=True)
        require(set(os.listdir(home / 'vms')) == {vm}, 'pristine')
        vm_directory = home / 'vms' / vm
        custody.hold(vm_directory, directory=True)
        require(set(os.listdir(vm_directory)) == {'config.json', 'disk.img', 'nvram.bin'}, 'pristine')
        env = {**ctx['ENV'], 'TART_HOME': str(home), 'TART_NO_AUTO_PRUNE': '1'}
        listing = parse(owned_command(ctx, [tart, 'list', '--source', 'local', '--format', 'json'], 30, env))
        require(type(listing) is list and len(listing) == 1 and listing[0].get('Name') == vm and
                listing[0].get('Source') == 'local' and listing[0].get('Running') is False and listing[0].get('State') == 'stopped', 'pristine')
        config_fd = custody.hold(vm_directory / 'config.json', maximum=65536, writable=True)
        # Do not open config.json again: closing a second FD in this process
        # would release Tart's whole-file POSIX PIDLock.
        fcntl.lockf(config_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        disk_fd = custody.hold(vm_directory / 'disk.img', maximum=128 * 1024 ** 3)
        nvram_fd = custody.hold(vm_directory / 'nvram.bin', maximum=64 * 1024 ** 2)
        hashes = [ctx['digest'](fd) for fd in (config_fd, disk_fd, nvram_fd)]
        require(hashes == [offline['configurationSha256'], offline['afterDiskSha256'], offline['nvramSha256']], 'source')
        require(not ctx['command'](['/usr/sbin/lsof', '-t', '-a', '-p', '^' + str(os.getpid()), '--',
            str(vm_directory / 'disk.img')], allowed=(0, 1)).strip(), 'pristine')
        configuration = parse(ctx['read'](config_fd, 65536))
        require(configuration.get('os') == 'darwin' and configuration.get('arch') == 'arm64' and
                configuration.get('diskFormat', 'raw') == 'raw' and
                re.fullmatch(r'[0-9a-f]{2}(:[0-9a-f]{2}){5}', configuration.get('macAddress', '')) and
                int(configuration['macAddress'][:2], 16) & 3 == 2, 'source')
        identifier = base64.b64decode(configuration.get('ecid', ''), validate=True)
        require(0 < len(identifier) <= 1024 and sha(identifier) == offline['factoryVZIdentifierSha256'], 'source')
        boot = ctx['daemon']('ai.aglit.customer-bootstrap', ['/usr/local/libexec/aglit-customer/tart-guest-agent', '--run-rpc',
            '--exec-wrapper=/usr/local/libexec/aglit-customer/customer-guest-enrollment', '--exec-wrapper=--rpc-gate'])
        ssh = ctx['daemon']('ai.aglit.customer-ssh', ['/usr/sbin/sshd', '-D', '-e', '-f', '/private/etc/ssh/aglit_customer_sshd_config'], ssh=True)
        standalone_sha = sha(ctx['read'](custody.hold(native_bundle / 'Contents/Resources' / STANDALONE_RECEIPT, maximum=65536), 65536))
        recipe = sha(json.dumps({'source': SOURCES, 'standaloneWorkerAdmissionSha256': standalone_sha,
            'vendor': ctx['VENDOR_COMMIT'], 'vendorCode': ctx['VENDOR_CODE'], 'boot': sha(boot), 'sshService': sha(ssh),
            'sshPolicy': sha(SHARED_ADMIN_SSH_POLICY)}, sort_keys=True).encode())
        require(recipe == offline['factoryRecipeSha256'] and standalone_sha == offline['standaloneWorkerAdmissionSha256'], 'source')
        manifest = {'kind': 'aglit-customer-mac-pristine-factory-v3', 'setupMode': 'pristine-first-boot', 'credentialPolicy': POLICY,
            'factoryId': offline['factoryId'], 'factoryMac': configuration['macAddress'], 'factoryVZIdentifierSha256': sha(identifier),
            'factoryConfigurationSha256': hashes[0], 'workerSourceCommit': input['workerSourceCommit'],
            'workerSha256': sha(binaries['customer-guest-enrollment']),
            'workerSchemaSha256': SOURCES['scripts/vm/mac/customer-guest-pristine-enrollment-v3.schema.json'],
            'guestAgentSourceCommit': ctx['VENDOR_COMMIT'], 'guestAgentSha256': sha(binaries['tart-guest-agent']),
            'servicePlistSha256': sha(boot), 'sshServicePlistSha256': sha(ssh), 'sshConfigSha256': sha(SHARED_ADMIN_SSH_POLICY), 'factoryRecipeSha256': recipe}
        files = {'usr/local/libexec/aglit-customer/customer-guest-enrollment': sha(binaries['customer-guest-enrollment']),
            'usr/local/libexec/aglit-customer/tart-guest-agent': sha(binaries['tart-guest-agent']),
            'usr/local/libexec/aglit-customer/customer-guest-pristine-enrollment-v3.schema.json': manifest['workerSchemaSha256'],
            'Library/LaunchDaemons/ai.aglit.customer-bootstrap.plist': sha(boot),
            'Library/LaunchDaemons/ai.aglit.customer-ssh.plist': sha(ssh),
            'private/var/db/aglit-customer-factory/manifest.json': sha(json.dumps(manifest, separators=(',', ':')).encode() + b'\n'),
            'private/etc/ssh/aglit_customer_sshd_config': sha(SHARED_ADMIN_SSH_POLICY)}
        require(files == offline['files'], 'source')
        custody.stable()
        result = {'kind': 'aglit-customer-mac-factory-export-v1', 'state': 'admitted-plan', 'toolingSourceCommit': input['toolingSourceCommit'],
            'inputSha256': sha(raw_input), 'factoryId': offline['factoryId'], 'vmName': vm,
            'factoryBirthSha256': input['factoryBirthSha256'], 'factoryPreparationSha256': input['factoryPreparationSha256'],
            'offlineReceiptSha256': input['offlineReceiptSha256'], 'manifestSha256': files['private/var/db/aglit-customer-factory/manifest.json'],
            'configurationSha256': hashes[0], 'diskSha256': hashes[1], 'diskBytes': os.fstat(disk_fd).st_size, 'nvramSha256': hashes[2],
            'archiveLimitBytes': ARCHIVE_LIMIT, 'capacity': capacity, 'normalBootPerformed': False, 'qualificationProven': False,
            'runtimeReady': False, 'modelAccountsCopied': False, 'distributionEligible': False}
        if len(argv) == 2:
            result['finalRawBytes'] = watcher.finish()
            watcher = None
            validate(result, parse(public_bytes(SCHEMA))['$defs']['plan'])
            return result
        STAGE = 'owned-export'
        ctx['queues'](custody, custody.owner)
        # Atomic candidate ownership also excludes a second factory exporter
        # that raced the initial read-only closed-layout admission.
        new_file(candidate / 'factory-export-pending.json', json.dumps({
            'kind': 'aglit-customer-mac-factory-export-pending-v1', 'state': 'pending', 'ownerPid': os.getpid(),
            'toolingSourceCommit': input['toolingSourceCommit'], 'inputSha256': sha(raw_input),
            'qualificationProven': False, 'distributionEligible': False}, sort_keys=True).encode() + b'\n', 0o600)
        staging = candidate / ('export-' + str(uuid.uuid4()))
        os.mkdir(staging, 0o700)
        staging_fd = custody.hold(staging, directory=True)
        archive = staging / 'factory.tvm'
        watcher.archive = archive
        require(not os.path.lexists(archive) and not os.path.lexists(candidate / 'factory.tvm'), 'custody')
        # Tart 2.32.1 truncates an explicitly named destination. Only this new,
        # held, private directory is ever passed to that command.
        owned_command(ctx, [tart, 'export', vm, archive], 5400, env)
        archive_fd = custody.hold(archive, maximum=ARCHIVE_LIMIT)
        require(os.fstat(archive_fd).st_uid == custody.owner and stat.S_IMODE(os.fstat(archive_fd).st_mode) == 0o600, 'custody')
        os.fsync(archive_fd)
        archive_sha = ctx['digest'](archive_fd)
        archive_bytes = os.fstat(archive_fd).st_size
        require([ctx['digest'](fd) for fd in (config_fd, disk_fd, nvram_fd)] == hashes and
                set(os.listdir(vm_directory)) == {'config.json', 'disk.img', 'nvram.bin'}, 'source')
        pins = input['nativeInputs']
        material = {'kind': 'aglit-customer-mac-shared-admin-qualification-input-v1', 'tartVersion': '2.32.1',
            'factorySourceCommit': input['workerSourceCommit'], 'workerProtocolSchemaSha256': manifest['workerSchemaSha256'],
            'archive': {'sha256': archive_sha, 'bytes': archive_bytes},
            'image': {'diskSha256': hashes[1], 'diskBytes': os.fstat(disk_fd).st_size, 'nvramSha256': hashes[2]}, 'manifest': manifest,
            'transportHelperSha256': pins['customer-tart-channel']['sha256'],
            'desktopPayload': {'sourceCommit': input['workerSourceCommit'],
                'schemaSha256': SOURCES['packages/host-app/electron/customer-mac-desktop-continuation-v3.schema.json'],
                'vncHelperSha256': pins['customer-mac-vnc-client']['sha256'], 'observerSha256': pins['customer-guest-desktop-observer']['sha256'],
                'observerBytes': pins['customer-guest-desktop-observer']['bytes']},
            'lifetimeHelper': {'kind': 'aglit-customer-tart-lifetime-helper-v1', 'sourceCommit': 'e9784ee490801ab93cd88c68d3bb7486f0c0bd1e',
                **pins['customer-tart-lifetime'], 'schemaSha256': '0fadddd0c15eb533d887483a7c526ab5673a3a21f2aca1c959927bad4a7cbbbf'},
            'credentialPolicy': POLICY}
        material_raw = json.dumps(material, indent=2).encode() + b'\n'
        new_file(staging / 'material.json', material_raw, 0o600)
        material_admission = parse(owned_command(ctx, [node, NATIVE, '--material', staging / 'material.json'], 180))
        require(material_admission == {'materialSha256': sha(material_raw)}, 'source')
        final_capacity = parse(owned_command(ctx, [node, NATIVE, '--capacity', input_file], 180))
        custody.stable()
        require(ctx['full_stamp'](os.lstat(scope)) == ctx['full_stamp'](scope_info), 'custody')
        # Keep the held archive open across the exclusive rename; then transfer
        # its named custody without ever rewriting or copying its bytes.
        held_archive = custody.held.pop(archive)
        try:
            exclusive_move(staging_fd, custody.hold(candidate, directory=True), 'factory.tvm')
            renamed = ctx['full_stamp'](os.fstat(archive_fd))
            # Darwin rename changes ctime. Only that expected field may change;
            # keep the same held inode/bytes/mtime/owner/mode and rehash below.
            require(renamed[:-1] == held_archive[1][:-1] and
                    ctx['full_stamp'](os.lstat(candidate / 'factory.tvm')) == renamed, 'custody')
            held_archive[1] = renamed
            custody.held[candidate / 'factory.tvm'] = held_archive
        except Exception:
            custody.held[archive] = held_archive
            raise
        custody.stable()
        watcher.archive = candidate / 'factory.tvm'
        new_file(native / 'material.json', material_raw, 0o600)
        require(ctx['digest'](archive_fd) == archive_sha, 'source')
        result['finalRawBytes'] = watcher.finish()
        watcher = None
        result.update(state='exported-unqualified', archiveSha256=archive_sha, archiveBytes=archive_bytes,
            materialSha256=sha(material_raw), finalCapacity=final_capacity)
        validate(result, parse(public_bytes(SCHEMA))['$defs']['receipt'])
        new_file(candidate / 'factory-export-receipt.json', json.dumps(result, sort_keys=True).encode() + b'\n', 0o600)
        os.fsync(custody.hold(candidate, directory=True))
        return result
    finally:
        try:
            if watcher is not None:
                watcher.finish()
        finally:
            custody.close()


if __name__ == '__main__':
    os.umask(0o077)
    try:
        print(json.dumps(run(sys.argv[1:]), sort_keys=True))
    except Exception:
        print(json.dumps({'kind': 'aglit-customer-mac-factory-export-failure-v1', 'state': 'rejected', 'phase': STAGE,
            'qualificationProven': False, 'runtimeReady': False, 'distributionEligible': False,
            'requiresOwnedRecovery': True, 'partialOutputPreserved': True}))
        sys.exit(2)
