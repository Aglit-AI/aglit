"""Exact Windows Codex alias/member proof; no generic npm alias admission.

The retained official source packages the platform vendor tree unchanged. Only
these 17 finding-bearing members are supported, at their one observed installed
alias path. A caller must supply its trusted release-source lock bytes and compare
actual whole-file bytes; package metadata and this packet alone admit nothing.
No network, payload reads, signature normalization or executable invocation occurs.
"""
import base64
import hashlib
import json
from pathlib import Path
import re


class ProofUnavailable(Exception):
    pass


def require(value):
    if not value:
        raise ProofUnavailable('public-codex-windows-proof-unavailable')


WRAPPER = '@openai/codex'
VERSION = '0.177.3'
ALIAS = '@openai/codex-win32-x64'
TARGET = WRAPPER + '@' + VERSION + '-win32-x64'
VENDOR = 'vendor/x86_64-pc-windows-msvc/'
INSTALLED = 'resources/app.asar.unpacked/node_modules/' + ALIAS + '/'
MEMBERS = {
    'bin/codex-code-mode-host.exe', 'bin/codex.exe', 'codex-path/rg.exe',
    'codex-resources/codex-command-runner.exe',
    'codex-resources/codex-windows-sandbox-setup.exe',
    'codex-resources/voice/bin/codex-voice-host.exe',
    'codex-resources/voice/bin/gio-2.0-0.dll',
    'codex-resources/voice/bin/gstapp-1.0-0.dll',
    'codex-resources/voice/bin/gstaudioconvert.dll',
    'codex-resources/voice/bin/gstaudioresample.dll',
    'codex-resources/voice/bin/gstcoreelements.dll',
    'codex-resources/voice/bin/gstopus.dll',
    'codex-resources/voice/bin/gstreamer-1.0-0.dll',
    'codex-resources/voice/bin/gstrtp.dll',
    'codex-resources/voice/bin/gstrtpmanager.dll',
    'codex-resources/voice/licenses/sljit.txt',
    'codex-resources/voice/licenses/zlib.txt',
}


def closed(value, keys):
    require(type(value) is dict and set(value) == set(keys))


def digest(value):
    require(type(value) is str and re.fullmatch('[a-f0-9]{64}', value))


def sri(value):
    require(type(value) is str and value.startswith('sha512-'))
    try:
        raw = base64.b64decode(value[7:], validate=True)
    except (ValueError, TypeError):
        require(False)
    require(len(raw) == 64 and base64.b64encode(raw).decode() == value[7:])


def blocks(text, key, indent):
    """Read only the exact canonical scalar/map shape used by the source lock."""
    pattern = r'^' + ' ' * indent + re.escape(key) + r':\n((?: {' + str(indent + 1) + r',}[^\n]*\n|\n)*)'
    return re.findall(pattern, text, re.M)


def packet():
    def unique(pairs):
        result = {}
        for key, value in pairs:
            require(key not in result)
            result[key] = value
        return result
    with Path(__file__).with_name('public-codex-windows-provenance.json').open('rb') as body:
        raw = body.read(32769)
    require(0 < len(raw) <= 32768)
    require(hashlib.sha256(raw).hexdigest() == 'ace3189670f0c17104eb16cda22de1fd8b029900aff2a59bd9453cdbf9b9014d')
    value = json.loads(raw, object_pairs_hook=unique)
    closed(value, ('kind', 'platform', 'sourceLock', 'wrapper', 'source', 'upstream', 'files'))
    require(value['kind'] == 'aglit-public-codex-windows-provenance-v2' and value['platform'] == 'win')
    # The packet and the updated lock ship together. Record the source base
    # and the digest of the resulting lock independently.
    closed(value['sourceLock'], ('baseCommit', 'sha256'))
    require(type(value['sourceLock']['baseCommit']) is str and
            re.fullmatch('[a-f0-9]{40}', value['sourceLock']['baseCommit']))
    digest(value['sourceLock']['sha256'])
    wrapper = value['wrapper']
    closed(wrapper, ('package', 'version', 'integrity', 'importer', 'specifier', 'alias', 'target'))
    require({key: item for key, item in wrapper.items() if key != 'integrity'} == {
        'package': WRAPPER, 'version': VERSION, 'importer': 'packages/desktop-app',
        'specifier': VERSION, 'alias': ALIAS, 'target': TARGET})
    sri(wrapper['integrity'])
    source = value['source']
    closed(source, ('package', 'version', 'url', 'tarballBytes', 'tarballSha256', 'integrity'))
    require(source['package'] == WRAPPER and source['version'] == VERSION + '-win32-x64' and
            source['url'] == 'https://registry.npmjs.org/@openai/codex/-/codex-' + VERSION + '-win32-x64.tgz' and
            type(source['tarballBytes']) is int and 0 < source['tarballBytes'] <= 512 * 1024**2)
    digest(source['tarballSha256'])
    sri(source['integrity'])
    upstream = value['upstream']
    closed(upstream, ('repository', 'commit', 'packagerPath', 'packagerSha256'))
    require(upstream['repository'] == 'https://github.com/openai/codex' and
            upstream['commit'] == '58a34cdec07973026e933ce8ee6d436df11d22b9' and
            upstream['packagerPath'] == 'codex-cli/scripts/build_npm_package.py')
    digest(upstream['packagerSha256'])
    require(type(value['files']) is list and len(value['files']) == len(MEMBERS))
    seen = set()
    for row in value['files']:
        closed(row, ('sourcePath', 'path', 'bytes', 'sha256'))
        require(type(row['sourcePath']) is str and row['sourcePath'].startswith('package/' + VENDOR))
        relative = row['sourcePath'][len('package/' + VENDOR):]
        require(relative in MEMBERS and relative not in seen and row['path'] == INSTALLED + VENDOR + relative and
                type(row['bytes']) is int and 0 < row['bytes'] <= 512 * 1024**2)
        digest(row['sha256'])
        seen.add(relative)
    require(seen == MEMBERS)
    return value


class Provenance:
    def __init__(self, lock_bytes):
        require(type(lock_bytes) is bytes and 0 < len(lock_bytes) <= 4 * 1024**2)
        value = packet()
        text = lock_bytes.decode('utf-8', errors='strict')
        # Multiple pnpm YAML documents are permitted by the current source lock;
        # selected importer/package/snapshot keys must each have exactly one match.
        importers = blocks(text, 'packages/desktop-app', 2)
        require(len(importers) == 1)
        dependencies = blocks(importers[0], 'dependencies', 4)
        require(len(dependencies) == 1)
        require(len(re.findall(r"^      ['\"]?" + re.escape(WRAPPER) + r"['\"]?:", dependencies[0], re.M)) == 1)
        selected_wrapper = blocks(dependencies[0], "'" + WRAPPER + "'", 6)
        require(selected_wrapper in (
            ['        specifier: ^' + VERSION + '\n        version: ' + VERSION + '\n'],
            ['        specifier: ' + VERSION + '\n        version: ' + VERSION + '\n'],
        ))
        packages = blocks(text, 'packages', 0)
        for name, integrity, suffix in [
            (WRAPPER + '@' + VERSION, value['wrapper']['integrity'], "    engines: {node: '>=16'}\n    hasBin: true\n\n"),
            (TARGET, value['source']['integrity'], "    engines: {node: '>=16'}\n    cpu: [x64]\n    os: [win32]\n\n"),
        ]:
            require(sum(len(re.findall(r"^  ['\"]?" + re.escape(name) + r"['\"]?:", section, re.M))
                        for section in packages) == 1)
            selected = [row for section in packages for row in blocks(section, "'" + name + "'", 2)]
            require(selected == ['    resolution: {integrity: ' + integrity + '}\n' + suffix])
        snapshots = blocks(text, 'snapshots', 0)
        require(sum(len(re.findall(r"^  ['\"]?" + re.escape(WRAPPER + '@' + VERSION) + r"['\"]?:", section, re.M))
                    for section in snapshots) == 1)
        selected = [row for section in snapshots for row in blocks(section, "'" + WRAPPER + '@' + VERSION + "'", 2)]
        require(len(selected) == 1)
        optional = blocks(selected[0], 'optionalDependencies', 4)
        require(len(optional) == 1 and
                len(re.findall(r"^      ['\"]?" + re.escape(ALIAS) + r"['\"]?:", optional[0], re.M)) == 1 and
                re.findall(r"^      '" + re.escape(ALIAS) + r"': '([^'\n]+)'$", optional[0], re.M) == [TARGET])
        self.value = value
        self.lock_sha256 = hashlib.sha256(lock_bytes).hexdigest()
        self.files = {row['path']: row for row in value['files']}

    def prove(self, name, length, sha256, platform):
        require(platform in ('mac', 'win') and type(name) is str and type(length) is int and
                0 <= length <= 512 * 1024**2)
        digest(sha256)
        if platform != 'win':
            return None
        row = self.files.get(name)
        if row is None or (row['bytes'], row['sha256']) != (length, sha256):
            return None
        source = self.value['source']
        return {'package': source['package'], 'version': source['version'], 'alias': ALIAS,
                'url': source['url'], 'integrity': source['integrity'],
                'archiveBytes': source['tarballBytes'], 'archiveSha256': source['tarballSha256'],
                'sourcePath': row['sourcePath'], 'bytes': length, 'sha256': sha256,
                'sourceLockSha256': self.lock_sha256}
