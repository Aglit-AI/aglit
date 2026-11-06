#!/usr/bin/env python3
"""Preserve missing managed workspace pointers through the existing local import API.

Invoked only by the enrolled Mac deploy adapter, with its source-bound public
registry entry and expected active generation. Never edits a signed app or an
existing workspace reference. An uncertain import is journaled, never replayed.
"""
import errno
import hashlib
import json
import os
import pathlib
import re
import socket
import sqlite3
import stat
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request


MAX_TREE_BYTES = 128 * 1024 * 1024
SAFE_ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}')


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def stamp(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def owned(path, directory=False, private=False):
    info = path.lstat()
    require(path.is_absolute() and path.resolve() == path and info.st_uid == os.getuid()
            and not info.st_mode & 0o022, 'Workspace file custody is unavailable')
    require(stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)
            and info.st_nlink == 1, 'Workspace payload must have ordinary owned files')
    require(not private or not info.st_mode & 0o077, 'Private workspace custody is unavailable')
    return info


def read(path, limit, private=False):
    before = owned(path, private=private)
    require(before.st_size <= limit, 'Workspace file exceeds preservation limit')
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as handle:
        initial = os.fstat(handle.fileno())
        raw = handle.read(limit + 1)
        final = os.fstat(handle.fileno())
    require(len(raw) <= limit and stamp(before) == stamp(initial) == stamp(final)
            == stamp(path.lstat()), 'Workspace file changed during preservation')
    return raw


def tree(root, private=False):
    owned(root, directory=True, private=private)
    rows, total = [], 0
    for parent, directories, files in os.walk(root, followlinks=False):
        for name in sorted(directories + files):
            path = pathlib.Path(parent) / name
            info = path.lstat()
            is_directory = stat.S_ISDIR(info.st_mode)
            owned(path, directory=is_directory, private=private)
            relative = path.relative_to(root).as_posix()
            if is_directory:
                rows.append({'path': relative, 'kind': 'directory'})
            else:
                raw = read(path, 32 * 1024 * 1024, private)
                total += len(raw)
                rows.append({'path': relative, 'kind': 'file', 'bytes': len(raw),
                             'sha256': digest(raw), 'executable': bool(info.st_mode & 0o100)})
            require(len(rows) <= 6000 and total <= MAX_TREE_BYTES,
                    'Workspace tree exceeds preservation limit')
    rows.sort(key=lambda row: row['path'])
    return rows, total, digest(json.dumps(rows, sort_keys=True, separators=(',', ':')).encode())


def runtime_occurrence(pid):
    require(isinstance(pid, int) and not isinstance(pid, bool) and pid > 0,
            'Original runtime PID is unavailable')
    observed = subprocess.run(['/bin/ps', '-p', str(pid), '-o', 'lstart=,comm='],
                              capture_output=True, timeout=5)
    if observed.returncode == 1 and not observed.stdout and not observed.stderr:
        return None
    require(observed.returncode == 0 and not observed.stderr and len(observed.stdout) <= 8192,
            'Native runtime occurrence is inaccessible')
    row = observed.stdout.decode().strip().split(None, 5)
    require(len(row) == 6 and row[5].startswith('/'), 'Native runtime occurrence is ambiguous')
    try:
        birth = time.mktime(time.strptime(' '.join(row[:5]), '%a %b %d %H:%M:%S %Y')) * 1000
    except ValueError:
        raise RuntimeError('Native runtime birth is unavailable')
    return (birth, row[5])


def require_closed_runtime_ports(generation):
    ports = [generation.get('mainPort'), generation.get('remotePort')]
    require(all(isinstance(port, int) and not isinstance(port, bool) and 1024 <= port <= 65535
                for port in ports) and len(set(ports)) == 2, 'Original runtime ports are unavailable')
    for port in ports:
        held = subprocess.run(['/usr/sbin/lsof', '-nP', '-t', '-iTCP:' + str(port),
                               '-sTCP:LISTEN'], capture_output=True, timeout=5)
        require(held.returncode == 1 and not held.stdout and not held.stderr,
                'Original runtime ports are not proved closed')
        try:
            with socket.create_connection(('127.0.0.1', port), timeout=1):
                raise RuntimeError('Original runtime loopback port remains open')
        except OSError as error:
            require(error.errno == errno.ECONNREFUSED,
                    'Original runtime loopback closure is ambiguous')


def provider_classifier(app):
    """Read exactly one existing leaf from the selected owner's signed ASAR."""
    # Reuse the same closed metadata reader used by release admission. Its source
    # comes from committed deploy tooling, never from the installed app/profile.
    reader = {'__name__': 'managed_workspace_asar_reader'}
    exec(compile(ASAR_INVENTORY_SOURCE, '<closed-asar-inventory>', 'exec'), reader)

    def member_name(name, seen):
        require(isinstance(name, str) and 0 < len(name) <= 2048 and '\\' not in name
                and ':' not in name and '\x00' not in name and not name.startswith('/')
                and all(part not in ['', '.', '..'] for part in name.split('/')),
                'Installed ASAR member path is invalid')
        require(name not in seen, 'Installed ASAR member is duplicated')
        seen.add(name)
        return name

    archive = app / 'Contents/Resources/app.asar'
    before = owned(archive)
    require(16 <= before.st_size <= 4 * 1024 ** 3, 'Installed ASAR exceeds inspection limit')
    with os.fdopen(os.open(archive, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as stream:
        base, nodes, _ = reader['read_inventory'](
            stream, before.st_size, require, member_name,
            lambda name: member_name(name, set()), 4 * 1024 ** 3, 200000)
        name = 'dist-electron/desktop-app/api/src/utils/provider-cli-process.js'
        member = nodes.get(name, {})
        require(member.get('kind') == 'packed' and 0 < member.get('size', 0) <= 262144,
                'Installed native provider lineage utility is unavailable')
        stream.seek(base + member['offset'])
        body = reader['MemberReader'](stream, member['size'], require)
        raw = body.read(member['size'])
        reader['match_integrity'](member['integrity'], body.observation(), require)
        require(stamp(before) == stamp(os.fstat(stream.fileno())) == stamp(archive.lstat()),
                'Installed ASAR changed during native ownership inspection')
    return raw


class WorkspacePreservation:
    def __init__(self, authority, expected_active):
        self.base = pathlib.Path.home() / 'Library/Application Support/Aglit AI'
        owned(self.base, directory=True)
        require(isinstance(authority, dict) and SAFE_ID.fullmatch(authority.get('deviceId', ''))
                and isinstance(authority.get('workspaces'), list)
                and 0 < len(authority['workspaces']) <= 16
                and isinstance(expected_active, str) and expected_active,
                'Source-bound managed workspace authority is required')
        self.authority, self.expected_active = authority, expected_active
        self.sdk = json.loads(read(self.base / 'ipc/sdk-ipc.json', 32768, True))
        url = urllib.parse.urlparse(self.sdk['httpBaseUrl'])
        require(url.scheme == 'http' and url.hostname in ['127.0.0.1', 'localhost', '::1']
                and not url.username and not url.password and not url.query and not url.fragment,
                'Existing loopback SDK authority is required')
        identity = authority['deviceIdentity']
        expected = subprocess.check_output(
            ['/usr/bin/openssl', 'pkey', '-pubin', '-outform', 'DER'],
            input=identity['publicKey'].encode(), stderr=subprocess.DEVNULL, timeout=5)
        require(digest(expected) == identity['publicKeyFingerprint'],
                'Source-bound registered identity is invalid')
        read(self.base / 'app-rsa-key.pem', 65536, True)
        actual = subprocess.check_output(
            ['/usr/bin/openssl', 'pkey', '-in', str(self.base / 'app-rsa-key.pem'),
             '-pubout', '-outform', 'DER'], stderr=subprocess.DEVNULL, timeout=5)
        require(actual == expected, 'Original runtime identity does not match registered device')
        self.workspaces = {}
        for entry in authority['workspaces']:
            require(isinstance(entry, dict) and all(isinstance(entry.get(key), str)
                    and SAFE_ID.fullmatch(entry[key]) for key in
                    ['workspaceId', 'slug', 'primaryAssistantEmployeeId']),
                    'Closed assigned workspace identities are required')
            require(entry['workspaceId'] not in self.workspaces,
                    'Assigned workspace identity is ambiguous')
            self.workspaces[entry['workspaceId']] = entry

    def request(self, route, body=None, port=None):
        origin = self.sdk['httpBaseUrl'] if port is None else 'http://127.0.0.1:' + str(port)
        headers = {'x-aglit-sdk-authorization': self.sdk['token']}
        raw = None
        if body is not None:
            raw = json.dumps(body).encode()
            headers['Content-Type'] = 'application/json'
        request = urllib.request.Request(origin + route, data=raw, headers=headers,
                                         method='GET' if body is None else 'POST')
        try:
            response = urllib.request.urlopen(request, timeout=10 if body is None else 40)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            raw = response.read(2 * 1024 * 1024 + 1)
            require(len(raw) <= 2 * 1024 * 1024, 'SDK workspace response exceeds limit')
            return response.code, json.loads(raw)

    def references(self, workspace_id):
        path = self.base / 'storage-v2.sqlite'
        owned(path)
        keys = ['reference:' + workspace_id, 'reference:aglref_' + workspace_id]
        connection = sqlite3.connect('file:' + str(path) + '?mode=ro', uri=True, timeout=2)
        try:
            connection.execute('PRAGMA query_only=ON')
            connection.execute('PRAGMA busy_timeout=1000')
            start = time.monotonic()
            connection.set_progress_handler(lambda: int(time.monotonic() - start > 2), 10000)
            rows = connection.execute(
                'SELECT key,value FROM storage_entries WHERE namespace=? '
                'AND key IN (?,?) AND deleted=0', ['workspaces', *keys]).fetchall()
            result = []
            for key, raw in rows:
                require(len(raw.encode()) <= 1024 * 1024, 'Workspace reference exceeds limit')
                value = json.loads(raw)
                require(isinstance(value, dict) and value.get('id') in
                        [workspace_id, 'aglref_' + workspace_id],
                        'Existing workspace reference identity is ambiguous')
                result.append({'key': key, 'sha256': digest(raw.encode()), 'value': value})
            return sorted(result, key=lambda row: row['key'])
        finally:
            connection.close()

    def selection(self):
        code, inventory = self.request('/__aglit/deploy/inventory')
        require(code == 200 and inventory.get('deviceId') == self.authority['deviceId']
                and inventory.get('activeGenerationId') == self.expected_active,
                'Original active runtime changed; workspace preserved')
        # Status cannot trigger first-active recovery: inventory already proved live selection.
        require(any(row.get('id') == self.expected_active and row.get('live') is True
                    for row in inventory.get('generations', [])), 'Selected runtime is not live')
        code, payload = self.request('/__aglit/deploy/status')
        require(code == 200, 'Original runtime metadata is unavailable')
        state = payload['supervisor']
        require(state['activeGenerationId'] == self.expected_active
                and state['process']['pid'] == inventory['supervisorPid'],
                'Original runtime owner changed; workspace preserved')
        generations = state['generations']
        generations = list(generations.values()) if isinstance(generations, dict) else generations
        selected = next(row for row in generations if row['id'] == self.expected_active)
        occurrence = subprocess.check_output(
            ['/bin/ps', '-p', str(selected['pid']), '-o', 'pid=,ppid=,lstart=,comm='],
            timeout=5).decode().strip().split(None, 7)
        require(len(occurrence) == 8 and int(occurrence[0]) == selected['pid']
                and occurrence[7] == str(pathlib.Path(selected['appPath']) / 'Contents/MacOS/Aglit AI'),
                'Original selected native occurrence is unavailable')
        identity = (self.expected_active, selected['pid'], ' '.join(occurrence[2:7]),
                    selected['appPath'], state['process']['pid'])
        return identity, selected, state, inventory

    def require_import_idle(self, selection):
        identity, selected, state, inventory = selection
        require(inventory.get('untrackedRuntimeCount') == 0 and not state.get('sessionPins'),
                'Retained, pinned or untracked runtime work defers workspace import')
        generations = state['generations']
        generations = list(generations.values()) if isinstance(generations, dict) else generations
        observed = inventory.get('generations')
        require(isinstance(observed, list) and len(observed) == len(generations)
                and len({row.get('id') for row in observed}) == len(observed)
                and {row.get('id') for row in observed} == {row.get('id') for row in generations}
                and all(isinstance(row.get('live'), bool) for row in observed)
                and isinstance(inventory.get('liveRuntimeCount'), int)
                and not isinstance(inventory.get('liveRuntimeCount'), bool)
                and inventory['liveRuntimeCount'] == sum(row['live'] for row in observed),
                'Runtime inventory counts are ambiguous')
        by_id = {row['id']: row for row in observed}
        closed = []
        for generation in generations:
            pid, reported = generation.get('pid'), by_id[generation['id']]
            if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
                require(reported['live'] is False and generation.get('status') in ('stopped', 'failed'),
                        'Retained runtime occurrence is unknown')
                continue
            occurrence = runtime_occurrence(pid)
            if pid != selected['pid']:
                require(generation.get('status') in ('stopped', 'failed'),
                        'A retained native runtime defers workspace import')
                if occurrence is not None:
                    started, stopped = generation.get('startedAt'), generation.get('stoppedAt')
                    require(reported['live'] is True and reported.get('pid') == pid
                            and all(isinstance(value, (int, float)) and not isinstance(value, bool)
                                    and 0 < value < occurrence[0] for value in (started, stopped))
                            and occurrence[1] != str(pathlib.Path(generation['appPath']) / 'Contents/MacOS/Aglit AI'),
                            'Retained original runtime closure is ambiguous')
                else:
                    require(reported['live'] is False, 'Runtime occurrence changed during inspection')
                require_closed_runtime_ports(generation)
                closed.append((generation, occurrence))
                continue
            require(occurrence is not None and generation['id'] == self.expected_active
                    and reported['live'] is True and reported.get('pid') == pid
                    and occurrence[1] == str(pathlib.Path(selected['appPath']) / 'Contents/MacOS/Aglit AI'),
                    'Original selected native occurrence changed')
            port = generation.get('mainPort')
            require(isinstance(port, int) and not isinstance(port, bool) and 1024 <= port <= 65535,
                    'Runtime work ownership cannot be inspected')
            code, drain = self.request('/system/deploy/drain-status', port=port)
            require(code == 200 and drain.get('generationId') == generation['id']
                    and drain.get('activeProviderInvocations') == 0
                    and drain.get('unknownProviderLinkages') == 0
                    and drain.get('activeTaskRuns') == []
                    and drain.get('providerTaskLinkages') == [],
                    'Provider, task or unknown ownership defers workspace import')
        # Reuse the deploy cold-recovery guard's durable native provider registry.
        registry = self.base / 'runtime/active-provider-invocations'
        if registry.exists():
            owned(registry, directory=True)
            records = list(registry.glob('*.json'))
            require(len(records) <= 512, 'Native provider ownership exceeds inspection limit')
            for path in records:
                record = json.loads(read(path, 65536))
                # Terminal history cannot claim a later reuse of its PID.
                if record.get('status') in ('released', 'stopped', 'ended'):
                    continue
                pid = record.get('pid')
                require(isinstance(pid, int) and not isinstance(pid, bool) and pid > 0,
                        'Native provider ownership is unknown')
                try:
                    os.kill(pid, 0)
                except ProcessLookupError:
                    continue
                raise RuntimeError('A registered native provider defers workspace import')
        runtime = pathlib.Path(selected['appPath']) / 'Contents/Resources/app.asar.unpacked/dist-electron'
        node = runtime / 'runtime/node'
        owned(node)
        subprocess.run(['/usr/bin/codesign', '--verify', '--strict', selected['appPath']],
                       capture_output=True, check=True, timeout=20)
        classifier = provider_classifier(pathlib.Path(selected['appPath']))
        # Only the existing leaf is initialized, in a context with no host
        # objects/functions. Never import the app/supervisor or expose a Node
        # require closure whose constructor could escape the context.
        script = r'''
const cp=require('node:child_process'),fs=require('node:fs'),vm=require('node:vm');
const context=vm.createContext(Object.create(null),{codeGeneration:{strings:false,wasm:false},microtaskMode:'afterEvaluate'});
vm.runInContext(`
  'use strict';
  const module={exports:{}},exports=module.exports;
  const process=undefined,global=undefined,Buffer=undefined,console=undefined;
  const require=name=>{
    if(name!=='path'&&name!=='node:path')throw Error('Unexpected native lineage import');
    // This leaf uses only POSIX basename on slash-normalized executable paths.
    // Define the primitive INSIDE the context; no host function crosses in.
    return Object.freeze({basename(value){
      if(typeof value!=='string')throw TypeError('Executable path required');
      const clean=value.replace(/\\/+$/,'');return clean.slice(clean.lastIndexOf('/')+1);
    }});
  };
`,context,{timeout:1000});
vm.runInContext(fs.readFileSync(0,'utf8'),context,{timeout:1000});
if(!vm.runInContext('typeof module.exports.isProviderCliCommand==="function"',context,{timeout:1000}))throw Error('Native lineage utility unavailable');
const snapshot=field=>{
  const text=cp.execFileSync('/bin/ps',['-axo',`pid=,ppid=,uid=,lstart=,${field}=`],{encoding:'utf8',timeout:5000,maxBuffer:2*1024*1024});
  return text.split('\n').filter(Boolean).map(line=>{
    const m=/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/.exec(line);
    if(!m)throw Error('Native lineage unavailable');
    return{pid:Number(m[1]),parent:Number(m[2]),uid:Number(m[3]),birth:m[4].replace(/\s+/g,' '),value:m[5]};
  });
};
const rows=snapshot('command'),executables=snapshot('comm');
const byPid=new Map(executables.map(row=>[row.pid,row]));
const roots=JSON.parse(process.argv[1]);
if(!Array.isArray(roots)||!roots.length||roots.length>512||roots.some(pid=>!Number.isSafeInteger(pid)||pid<=0))throw Error('Native lineage roots unavailable');
const owners=new Set(roots),allRows=[...rows,...executables];
for(const pid of roots)if(!rows.some(row=>row.pid===pid)||!byPid.has(pid))throw Error('Native lineage owner unavailable');
for(let i=0;i<allRows.length;i++){let changed=false;for(const row of allRows)if(owners.has(row.parent)&&!owners.has(row.pid)){owners.add(row.pid);changed=true;}if(!changed)break;}
// Both snapshots must describe the same native occurrences throughout the
// lineage. A process that appears, exits or changes parent defers the import.
const commands=new Map(rows.map(row=>[row.pid,row]));
for(const pid of owners){
  const row=commands.get(pid),executable=byPid.get(pid);
  if(!row||!executable||row.parent!==executable.parent||row.birth!==executable.birth)throw Error('Native lineage occurrence changed');
}
const requireClosed=pid=>{
  const observed=cp.spawnSync('/bin/ps',['-p',String(pid),'-o','pid='],{encoding:'utf8',timeout:5000});
  if(observed.error||observed.signal||observed.status!==1||observed.stdout||observed.stderr)throw Error('Unmatched native occurrence remains live');
};
for(const row of executables)if(row.uid===process.getuid()&&!commands.has(row.pid))requireClosed(row.pid);
let busy=false;
for(const row of rows)if(row.uid===process.getuid()){
  const peer=byPid.get(row.pid);
  if(!peer){requireClosed(row.pid);continue;}
  if(peer.uid!==row.uid||peer.parent!==row.parent||peer.birth!==row.birth)throw Error('Native process occurrence changed');
  if(/\/[^/]*aglit[^/]*\.app\/Contents\/MacOS\/(?:Aglit AI|Electron)$/i.test(peer.value)&&!roots.includes(row.pid))throw Error('Another native Aglit runtime defers import');
  const executable=byPid.get(row.pid).value;
  // macOS ps command text does not quote executable paths containing spaces.
  // Supply comm separately to the SAME signed classifier, using its quoted
  // first-token contract; retain command classification for node CLI scripts.
  if(executable.includes('"'))throw Error('Native executable metadata unavailable');
  context.executableCommand='"'+executable+'"';context.command=row.value;
  const executableClassified=vm.runInContext('module.exports.isProviderCliCommand(executableCommand)',context,{timeout:100});
  const commandClassified=vm.runInContext('module.exports.isProviderCliCommand(command)',context,{timeout:100});
  if(typeof executableClassified!=='boolean'||typeof commandClassified!=='boolean')throw Error('Native lineage result unavailable');
  if(executableClassified||commandClassified)busy=true;
}
console.log(JSON.stringify({busy}));
'''
        native = subprocess.run([str(node), '-e', script, json.dumps([selected['pid'], state['process']['pid']])],
                                env={'PATH': '/usr/bin:/bin', 'HOME': str(pathlib.Path.home())},
                                input=classifier, cwd=self.base, capture_output=True, timeout=12, check=True)
        require(len(native.stdout) <= 4096 and json.loads(native.stdout).get('busy') is False,
                'Native provider lineage defers workspace import')
        for generation, occurrence in closed:
            require(runtime_occurrence(generation['pid']) == occurrence,
                    'Retained native occurrence changed during inspection')
            require_closed_runtime_ports(generation)
        require(self.selection()[0] == identity, 'Runtime owner changed before workspace import')

    def source(self, selected, entry):
        root = pathlib.Path(selected['appPath']) / 'Contents/Resources/workspaces' / entry['slug']
        owned(root, directory=True)
        metadata = json.loads(read(root / 'metadata.json', 1024 * 1024))
        agents = json.loads(read(root / 'agents/user-agents.json', 8 * 1024 * 1024))
        assignments = [row for row in metadata.get('deviceAssignments', [])
                       if row.get('primaryLaptopDeviceId') == self.authority['deviceId']]
        require(metadata.get('workspaceId') == entry['workspaceId'] and len(assignments) == 1
                and assignments[0].get('employeeId') == entry['primaryAssistantEmployeeId']
                and isinstance(agents, list) and sum(row.get('id') == entry['primaryAssistantEmployeeId']
                    and row.get('hidden') is not True for row in agents) == 1,
                'Original assigned workspace manifest does not match registered device')
        return root

    def private_directory(self, path):
        if not path.exists():
            path.mkdir(mode=0o700)
        info = owned(path, directory=True, private=True)
        require(stat.S_IMODE(info.st_mode) == 0o700, 'Private workspace directory mode700 is required')

    def preserve(self, entry, source, manifest, total, tree_hash, selection):
        self.require_import_idle(selection)
        require(not self.references(entry['workspaceId']),
                'A workspace reference appeared; preserve it without replacement')
        space = os.statvfs(self.base)
        require(space.f_bavail * space.f_frsize >= total,
                'Insufficient space for the measured workspace copy')
        parent = self.base
        for component in ['managed-workspaces', entry['workspaceId']]:
            parent /= component
            self.private_directory(parent)
        attempt = parent / 'preservation-import-attempt.json'
        # Exclusive across content revisions. Never resend after an unknown POST outcome.
        fd = os.open(attempt, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as handle:
            json.dump({'state': 'prepared-no-import-request', 'treeSha256': tree_hash,
                       'workspaceId': entry['workspaceId']}, handle)
            handle.flush()
            os.fsync(handle.fileno())
        parent /= tree_hash
        self.private_directory(parent)
        target = parent / entry['slug']
        if not target.exists():
            self.private_directory(target)
            for row in manifest:
                destination = target / row['path']
                if row['kind'] == 'directory':
                    self.private_directory(destination)
                else:
                    raw = read(source / row['path'], 32 * 1024 * 1024)
                    require(len(raw) == row['bytes'] and digest(raw) == row['sha256'],
                            'Original workspace changed before copy')
                    fd = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL,
                                 0o700 if row['executable'] else 0o600)
                    with os.fdopen(fd, 'wb') as handle:
                        handle.write(raw)
                        handle.flush()
                        os.fsync(handle.fileno())
        require(tree(target, True) == (manifest, total, tree_hash)
                and tree(source) == (manifest, total, tree_hash), 'Private workspace copy does not match source')
        current = self.selection()
        require(current[0] == selection[0] and not self.references(entry['workspaceId']),
                'Runtime or workspace reference changed before normal import')
        self.require_import_idle(current)
        fd = os.open(attempt, os.O_WRONLY | os.O_TRUNC | os.O_NOFOLLOW)
        with os.fdopen(fd, 'w') as handle:
            json.dump({'state': 'import-request-outcome-unknown', 'treeSha256': tree_hash,
                       'workspaceId': entry['workspaceId']}, handle)
            handle.flush()
            os.fsync(handle.fileno())
        code, result = self.request('/workspaces/import',
                                    {'packagePath': str(target), 'updatePreference': 'manual'})
        reference = result.get('reference', {})
        receipt = {'state': 'normal-import-response-received', 'http': code,
                   'success': result.get('success') is True, 'workspaceId': entry['workspaceId'],
                   'treeSha256': tree_hash, 'files': sum(row['kind'] == 'file' for row in manifest),
                   'bytes': total, 'referenceMatches': reference.get('id') == entry['workspaceId']
                   and reference.get('packageRoot') == str(target),
                   'selectionUnchanged': self.selection()[0] == selection[0]}
        fd = os.open(parent / 'preservation-import-receipt.json',
                     os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as handle:
            json.dump(receipt, handle)
            handle.flush()
            os.fsync(handle.fileno())
        stored = self.references(entry['workspaceId'])
        require(code == 200 and receipt['success'] and receipt['referenceMatches']
                and receipt['selectionUnchanged'] and len(stored) == 1
                and stored[0]['value'].get('packageRoot') == str(target)
                and stored[0]['value'].get('sourceType') == 'local_path'
                and stored[0]['value'].get('enabled') is True,
                'Normal workspace import not confirmed; inspect durable receipt without replay')
        return receipt

    def run(self):
        selection = self.selection()
        results, missing = [], []
        for workspace_id, entry in self.workspaces.items():
            references = self.references(workspace_id)
            if references:
                # Preserve custom/disabled/latest/manifest pointers exactly. The normal
                # workspace loader and strict deployment MCP gate still validate them.
                results.append({'workspaceId': workspace_id, 'state': 'existing-reference-unchanged',
                                'referenceHashes': [row['sha256'] for row in references]})
                continue
            source = self.source(selection[1], entry)
            manifest, total, tree_hash = tree(source)
            missing.append((entry, source, manifest, total, tree_hash))
        for entry, source, manifest, total, tree_hash in missing:
            results.append(self.preserve(entry, source, manifest, total, tree_hash, selection))
        require(self.selection()[0] == selection[0], 'Original owner changed during workspace preservation')
        return {'success': True, 'workspaces': results}


if __name__ == '__main__':
    try:
        result = WorkspacePreservation(AUTHORITY, EXPECTED_ACTIVE_GENERATION_ID).run()
    except RuntimeError as error:
        print(json.dumps({'success': False, 'error': 'managed_private_workspace_preservation_deferred',
                          'reason': str(error)}))
        raise SystemExit(1)
    except Exception:
        # Private material, HTTP bodies and native command arguments never enter deploy logs.
        print(json.dumps({'success': False, 'error': 'managed_private_workspace_preservation_deferred'}))
        raise SystemExit(1)
    print(json.dumps(result))
