#!/usr/bin/env python3
"""Read-only inspection of the actual installer and update ZIP. Never launch applications; only isolated native-handler contract methods run."""
import base64
import hashlib
import contextlib
import gzip
import io
import importlib.util
import json
import os
import pathlib
import posixpath
import re
import shutil
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile

_vendor_spec = importlib.util.spec_from_file_location('release_public_vendor', pathlib.Path(__file__).with_name('public_vendor_provenance.py'))
public_vendor = importlib.util.module_from_spec(_vendor_spec)
_vendor_spec.loader.exec_module(public_vendor)
_shared_spec = importlib.util.spec_from_file_location('shared_zip', pathlib.Path(__file__).with_name('inspect-shared-release-zip.py'))
shared_zip = importlib.util.module_from_spec(_shared_spec)
_shared_spec.loader.exec_module(shared_zip)
_asar_spec = importlib.util.spec_from_file_location('asar_closed_inventory', pathlib.Path(__file__).with_name('asar-closed-inventory.py'))
asar_closed = importlib.util.module_from_spec(_asar_spec)
_asar_spec.loader.exec_module(asar_closed)
_zip_envelope_spec = importlib.util.spec_from_file_location('public_zip_envelope', pathlib.Path(__file__).with_name('public_zip_envelope.py'))
public_zip_envelope = importlib.util.module_from_spec(_zip_envelope_spec)
_zip_envelope_spec.loader.exec_module(public_zip_envelope)
_npm_spec = importlib.util.spec_from_file_location('release_public_npm', pathlib.Path(__file__).with_name('public_npm_provenance.py'))
public_npm = importlib.util.module_from_spec(_npm_spec)
_npm_spec.loader.exec_module(public_npm)
_renderer_spec = importlib.util.spec_from_file_location('release_renderer_literals', pathlib.Path(__file__).with_name('public_renderer_literal_provenance.py'))
public_renderer = importlib.util.module_from_spec(_renderer_spec)
_renderer_spec.loader.exec_module(public_renderer)
_sdk_spec = importlib.util.spec_from_file_location('release_sdk_sources', pathlib.Path(__file__).with_name('public_sdk_source_provenance.py'))
public_sdk = importlib.util.module_from_spec(_sdk_spec)
_sdk_spec.loader.exec_module(public_sdk)
_dotnet_spec = importlib.util.spec_from_file_location('release_dotnet_components', pathlib.Path(__file__).with_name('public_dotnet_component_provenance.py'))
public_dotnet = importlib.util.module_from_spec(_dotnet_spec)
_dotnet_spec.loader.exec_module(public_dotnet)
_nsis_spec = importlib.util.spec_from_file_location('release_nsis_outer', pathlib.Path(__file__).with_name('public_nsis_windows_provenance.py'))
public_nsis = importlib.util.module_from_spec(_nsis_spec)
_nsis_spec.loader.exec_module(public_nsis)
_native_spec = importlib.util.spec_from_file_location('native_elicitation_contract', pathlib.Path(__file__).with_name('native_elicitation_contract.py'))
native_elicitation = importlib.util.module_from_spec(_native_spec)
_native_spec.loader.exec_module(native_elicitation)

_cua_spec = importlib.util.spec_from_file_location('release_codex_computer_use', pathlib.Path(__file__).with_name('public_codex_computer_use_provenance.py'))
public_cua = importlib.util.module_from_spec(_cua_spec)
_cua_spec.loader.exec_module(public_cua)
CODEX_COMPUTER_USE_PIN = None

MAX_FILE = 2 * 1024**3
MAX_TOTAL = 16 * 1024**3
MAX_ENTRIES = 150000
EMAIL_LOCAL_BYTE = rb"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]"
EMAIL_DOMAIN_START = rb'@[A-Za-z0-9]'
EMAIL_LOCAL_CANDIDATE = re.compile(EMAIL_LOCAL_BYTE)
EMAIL_DOMAIN_CANDIDATE = re.compile(EMAIL_DOMAIN_START)
RULES = (
    ('email-address', EMAIL_LOCAL_BYTE + rb'{1,128}' + EMAIL_DOMAIN_START + rb'[A-Za-z0-9.-]{0,190}\.[A-Za-z]{2,63}\b'),
    ('private-key', rb'-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----'),
    # Stateless GitHub tokens include an App ID, underscores and JWT separators.
    ('access-token', rb'\b(?:gh[pousr]_[A-Za-z0-9._-]{30,8192}|github_pat_[A-Za-z0-9_]{30,255}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,255}|(?:AKIA|ASIA)[A-Z0-9]{16}|npm_[A-Za-z0-9_]{30,255}|glpat-[A-Za-z0-9_-]{20,255}|AIza[A-Za-z0-9_-]{30,100}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b'),
    ('credential-url', rb'\b(?:https?|ssh)://[^\s/"\'<>:@]{1,128}:[^\s/"\'<>@]{1,512}@'),
    ('private-network', rb'\b[a-z0-9.-]{1,128}\.tail[0-9a-z]+\.ts\.net\b'),
    ('developer-profile', rb'(?:/Users/|/home/|[A-Z]:\\Users\\)[^\s/\\"\'<>]{1,128}[\\/]'),
    ('private-identity', rb'(?!)'),
)
RULES = tuple((name, re.compile(pattern, re.I)) for name, pattern in RULES)
FORBIDDEN = re.compile(r'(^|/)(?:\.env(?:\.[^/]*)?|\.git|credentials\.json|app-rsa-key\.pem|id_rsa|id_ed25519|managed-device-data\.json|managed-device-registry\.json|(?:generated-enterprise-workspaces|team-device-roster|hosted-sites)\.json|registered-device-catalog\.json|managed-vm-images\.json|.*\.(?:sqlite|sqlite3|db|p12|pfx|key))($|/)|(^|/)(?:enterprise-workspaces|company-assets)(/|$)|/workspaces/enterprise(/|$)', re.I)
PRIVATE_STATE_NAMES = {
    '.codex', '.ssh', '.aglit-ai', '.aws', '.azure', '.gnupg',
    '.npmrc', '.netrc', '.pypirc', 'codex-home', 'codex-proxy-home',
    'auth.json', 'sdk-ipc.json', 'application_default_credentials.json',
    'cookies', 'login data', 'token.json', 'tokens.json',
    'workspace-config.json', 'workspace-configs.json', 'workspace-settings.json',
    'team-config.json', 'team-configs.json', 'team-settings.json',
    'company-config.json', 'company-configs.json',
}
count = 0
total = 0
TARGET_PLATFORM = None
WINDOWS_DESKTOP_SIGNED = False
WINDOWS_CLI_MEMBERS = frozenset()
WINDOWS_CLI_VENDOR_PINS = {}
WINDOWS_OPENSSH_ARCHIVE_SHA = None
WINDOWS_VERIFIED_CLI_ARCHIVES = set()
WINDOWS_OPENSSH_PINS_PATH = 'packages/desktop-app/scripts/windows-openvmm-pins.cjs'
WINDOWS_CLI_PINS_PATH = 'scripts/deploy/customer-cli-bootstrap-vendors.json'
WINDOWS_CLI_ARCHIVE = 'resources/customer-cli-bootstrap.zip'
WINDOWS_OPENSSH_ARCHIVE = 'resources/windows-openvmm/OpenSSH-Win64.zip'
# Exact packaged paths and entire public file hashes. Firmware comes from the
# v26.0.42 x64 VS2022 Release archive. OpenSSH entries come from Microsoft's
# v10.4.0.0p1 Preview archive. The notices match the build's approved license
# aggregation, including the public OpenSSH license and notice suffix.
WINDOWS_VM_PUBLIC_FILES = {
    'resources/windows-openvmm/MSVM.fd':
        (6291456, '8d6848e704274f6f7258428d341dc7c9087fc793ea3dee9962ada91598b65228'),
    'resources/windows-openvmm/NOTICE.txt':
        (61489, '10a6c0a46779bf0b8c48e69fea5b16d0e0543e6d6799d8e02844d51ecf9509aa'),
    'resources/windows-openvmm/openssh/ssh.exe':
        (1500960, 'ee115a1b833261034dcb2e5b862e6571f6dcedc084c555ea0df45ae7fd42c5e0'),
    'resources/windows-openvmm/openssh/sftp.exe':
        (462640, '726cafe6c451cd725b7e7c3bf0ffbe08197e27d9482af6302999d60537b29f67'),
    'resources/windows-openvmm/openssh/ssh-keygen.exe':
        (990000, 'a7370caccfe212af57f10f0b87e366a8977139dc08146106d2b80d1433b85b38'),
    'resources/windows-openvmm/openssh/libcrypto.dll':
        (1801032, 'b4cbfd202d52ec0f094bfa328414c74b05b51234df95d2eb42e5fdb47160c9b5'),
}
WINDOWS_VM_TRANSPORT_NODE = 'resources/windows-host-transport/node.exe'
WINDOWS_PACKAGED_NODE = 'resources/app.asar.unpacked/dist-electron/runtime/node.exe'
PRIVATE_LITERALS = ()
# Memoize pure privacy checks only within one admitted native inspection.
PRIVATE_WINDOW_LIMIT = 16_384
private_windows = set()
# Private structural observations; public release receipt remains its closed schema.
# Header pre-sign metadata is never used as final unpacked-byte authority.
ASAR_METADATA_OBSERVATIONS = []
NPM_PROVENANCE = None
CODEX_WINDOWS_PROVENANCE = None
CODEX_MACOS_PROVENANCE = None
SDK_PROVENANCE = None
SOURCE_LOCK_BYTES = None
SOURCE_PATCH_BYTES = None
SOURCE_COMMIT = None
WINDOWS_ELECTRON_CHANNEL = None
WINDOWS_ELECTRON_MODULE = None
OWNED_SOURCE_PROVENANCE = None
API_ROUTE_PROVENANCE = None
TECHNICAL_LITERAL_PROVENANCE = None
RENDERER_LITERAL_PROVENANCE = None
SDK_SOURCE_BLOBS = None
DOTNET_SOURCE_BLOBS = None
OAUTH_PROXY_SOURCE_BLOBS = None
OAUTH_PROXY_MODULE = None
ICON_SOURCE_BLOB = None
WINDOWS_ICON_SOURCE_BLOB = None
TRAY_SOURCE_BLOB = None
PUBLIC_BYTE_RANGES = {}
PORTABLE_GIT_PROVENANCE = None
OWNED_OCCURRENCE_PATHS = (
    'packages/desktop-app/api/src/services/tool/shared/tool-git.ts',
    'packages/desktop-app/api/src/remote-access-server.ts',
    'packages/desktop-app/electron/main.ts',
)
ROUTE_SCHEMA_PATHS = (
    'packages/types/schema/api.openapi.yaml',
    'packages/types/schema/public-api.openapi.yaml',
)
OWNED_SOURCE_PATHS = OWNED_OCCURRENCE_PATHS + ROUTE_SCHEMA_PATHS + (
    'packages/desktop-app/api/src/middleware/remote-api-access-security-middleware.ts',
    'packages/desktop-app/api/src/services/chat/invitation-email-sender.ts',
    'packages/desktop-app/api/src/services/core/auto-updater-service.ts',
    'packages/desktop-app/api/src/services/task/task-email-relay-service.ts',
    'packages/types/src/i18n/translations/en.ts',
    'packages/types/src/social-links.ts',
    'packages/public-api/src/worker/team-access-catalog-shared.ts',
    'packages/pipeline-app/src/pipeline-controller-manifest.cjs',
    'packages/pipeline-app/src/pipeline-controller-source.cjs',
    'packages/host-app/electron/customer-mac-vendor-consumer.ts',
    'scripts/deploy/npm-runtime-readiness.cjs',
    'scripts/deploy/npm-runtime-contract.cjs',
    'packages/types/schema/runtime-api.openapi.yaml',
    'packages/pipeline-app/src/device-pipeline-controls.cjs',
) + public_renderer.SOURCE_PATHS + public_sdk.SOURCE_PATHS + public_dotnet.SOURCE_PATHS
SDK_SOURCE_PATHS = ('packages/sdk/LICENSE', 'packages/sdk/package.json')
ICON_SOURCE_PATH = 'assets/icons/icon.icns'
TRAY_SOURCE_PATH = 'packages/desktop-app/resources/assets/icons/aglit-trayTemplate@2x.png'
WINDOWS_TRAY_MEMBER = 'resources/assets/icons/aglit-trayTemplate@2x.png'

def owned_source_paths():
    return tuple(dict.fromkeys(OWNED_SOURCE_PATHS + (SDK_SOURCE_PATHS + (ICON_SOURCE_PATH, TRAY_SOURCE_PATH) if TARGET_PLATFORM == 'mac' else ('assets/icons/icon.ico', TRAY_SOURCE_PATH))))


def oauth_proxy():
    global OAUTH_PROXY_MODULE
    if OAUTH_PROXY_MODULE is None:
        spec = importlib.util.spec_from_file_location('release_public_oauth_proxy',
            pathlib.Path(__file__).with_name('public_oauth_proxy_provenance.py'))
        OAUTH_PROXY_MODULE = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(OAUTH_PROXY_MODULE)
    return OAUTH_PROXY_MODULE

PUBLIC_BYTE_PREFIXES = {}
NATIVE_ELICITATION_CONTRACT = None
INSPECTION_PHASE = 'arguments'

class Rejected(Exception):
    pass

def need(condition, reason):
    if not condition:
        raise Rejected(reason)


def annotate_member_rejection(error, name, length):
    """Best-effort closed metadata on a final leaf failure, never match data."""
    try:
        if (hasattr(error, '_member_rejection') or str(error) not in {key for key, _ in RULES} or
                type(name) is not str or not 0 < len(name) <= 2048 or
                type(length) is not int or not 0 <= length <= MAX_FILE):
            return
        frame, line, walked = error.__traceback__, 0, 0
        while frame is not None and walked < 64:
            if frame.tb_frame.f_code.co_filename == __file__ and frame.tb_frame.f_code.co_name != 'need':
                line = frame.tb_lineno
            frame, walked = frame.tb_next, walked + 1
        if frame is not None or not 0 < line <= 1000000:
            return
        error._member_rejection = {
            'kind': 'aglit-release-member-rejection-v1', 'category': str(error),
            'memberNameSha256': hashlib.sha256(name.encode('utf-8')).hexdigest(),
            'memberBytes': length, 'sourceFile': 'scan-github-release.py',
            'line': line, 'offset': None,
        }
    except Exception:
        pass


def print_member_rejection(error):
    try:
        row = getattr(error, '_member_rejection', None)
        if (type(row) is not dict or set(row) != {'kind', 'category', 'memberNameSha256',
                'memberBytes', 'sourceFile', 'line', 'offset'} or
                row['kind'] != 'aglit-release-member-rejection-v1' or
                row['category'] != str(error) or row['category'] not in {key for key, _ in RULES} or
                type(row['memberNameSha256']) is not str or not re.fullmatch('[a-f0-9]{64}', row['memberNameSha256']) or
                type(row['memberBytes']) is not int or not 0 <= row['memberBytes'] <= MAX_FILE or
                row['sourceFile'] != 'scan-github-release.py' or
                type(row['line']) is not int or not 0 < row['line'] <= 1000000 or row['offset'] is not None):
            return
        line = 'Release member rejection: ' + json.dumps(row, separators=(',', ':'))
        if len(line.encode('utf-8')) + 1 <= 1024:
            print(line, file=sys.stderr)
    except Exception:
        pass


def print_inspection_failure(error):
    """Fixed class and owned scanner coordinate; never exception text or trace."""
    try:
        classes = {OSError: 'OSError', FileNotFoundError: 'FileNotFoundError',
                   PermissionError: 'PermissionError', ValueError: 'ValueError',
                   TypeError: 'TypeError', KeyError: 'KeyError', IndexError: 'IndexError',
                   RuntimeError: 'RuntimeError', TimeoutError: 'TimeoutError',
                   ConnectionError: 'ConnectionError', ConnectionResetError: 'ConnectionResetError',
                   EOFError: 'EOFError', UnicodeDecodeError: 'UnicodeDecodeError',
                   MemoryError: 'MemoryError', OverflowError: 'OverflowError',
                   struct.error: 'StructError', zipfile.BadZipFile: 'BadZipFile',
                   gzip.BadGzipFile: 'BadGzipFile', json.JSONDecodeError: 'JSONDecodeError',
                   subprocess.TimeoutExpired: 'TimeoutExpired',
                   subprocess.CalledProcessError: 'CalledProcessError',
                   AttributeError: 'AttributeError', AssertionError: 'AssertionError',
                   NameError: 'NameError', UnboundLocalError: 'UnboundLocalError'}
        phases = {'arguments', 'source-configuration', 'zip-inspection', 'package-binding',
                  'installer-inspection', 'native-elicitation', 'asset-hash',
                  'blockmap-inspection', 'receipt'}
        if INSPECTION_PHASE not in phases:
            return
        row = {'kind': 'aglit-release-inspection-failure-v1', 'operation': 'python-scanner',
               'phase': INSPECTION_PHASE, 'errorClass': classes.get(type(error), 'Other')}
        frame, scanner_line, walked = error.__traceback__, None, 0
        while frame is not None and walked < 64:
            if frame.tb_frame.f_code.co_filename == __file__:
                scanner_line = frame.tb_lineno
            frame, walked = frame.tb_next, walked + 1
        if frame is None and type(scanner_line) is int and 0 < scanner_line <= 1000000:
            row['scannerLine'] = scanner_line
        line = 'Release inspection failure: ' + json.dumps(row, separators=(',', ':'))
        if len(line.encode('utf-8')) + 1 <= 1024:
            print(line, file=sys.stderr)
    except Exception:
        pass


def release_source_blob(source, relative, maximum):
    repo = pathlib.Path(__file__).resolve().parents[2]
    env = {key: os.environ[key] for key in ('PATH', 'SystemRoot') if key in os.environ}
    env['GIT_NO_REPLACE_OBJECTS'] = '1'
    args = ['git', '--no-replace-objects', '-C', str(repo), 'cat-file']
    item = source + ':' + relative
    size = subprocess.run(args + ['-s', item], env=env, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30)
    need(size.returncode == 0 and re.fullmatch(rb'[0-9]{1,8}\n?', size.stdout) and
         0 < int(size.stdout) <= maximum, 'source-blob-proof')
    body = subprocess.run(args + ['blob', item], env=env, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30)
    need(body.returncode == 0 and len(body.stdout) == int(size.stdout), 'source-blob-proof')
    return body.stdout



DESKTOP_ENVIRONMENT = None
DESKTOP_PACKAGE_METADATA_OBSERVATIONS = 0

def application_name():
    return (DESKTOP_ENVIRONMENT['productName'] if DESKTOP_ENVIRONMENT else 'Aglit AI') + '.app'

def canonical_release_name(name):
    if not DESKTOP_ENVIRONMENT:
        return name
    product = DESKTOP_ENVIRONMENT['productName']
    # Only the closed source-owned brand changes. Every logical member keeps
    # its original exact-byte privacy/provenance rule and all native bytes stay unchanged.
    return '/'.join(part.replace(product, 'Aglit AI') if part.startswith(product) else part
                    for part in name.split('/'))

def actual_release_name(name):
    if not DESKTOP_ENVIRONMENT:
        return name
    product = DESKTOP_ENVIRONMENT['productName']
    return '/'.join(part.replace('Aglit AI', product) if part.startswith('Aglit AI') else part
                    for part in name.split('/'))

class LogicalReleaseZip:
    def __init__(self, archive):
        self.archive = archive
        self.names = {}
        for actual in archive.namelist():
            logical = canonical_release_name(actual)
            need(logical not in self.names, 'scoped-release-path-collision')
            self.names[logical] = actual
    def __enter__(self):
        self.archive.__enter__()
        return self
    def __exit__(self, *args):
        return self.archive.__exit__(*args)
    def namelist(self):
        return [canonical_release_name(name) for name in self.archive.namelist()]
    def infolist(self):
        return [self.getinfo(name) for name in self.namelist()]
    def getinfo(self, name):
        import copy
        value = copy.copy(self.archive.getinfo(self.names[name]))
        value.filename = canonical_release_name(value.filename)
        value.orig_filename = value.filename
        return value
    def read(self, name, *args):
        return self.archive.read(self.names[name.filename if isinstance(name, zipfile.ZipInfo) else name], *args)
    def open(self, name, *args):
        return self.archive.open(self.names[name.filename if isinstance(name, zipfile.ZipInfo) else name], *args)

def release_zip(value):
    return LogicalReleaseZip(zipfile.ZipFile(value))

def configure_desktop_environment(value, blobs, package):
    global DESKTOP_ENVIRONMENT
    DESKTOP_ENVIRONMENT = None
    if value is None:
        return
    need(package == 'desktop-app' and type(value) is dict, 'desktop-environment-source-binding')
    raw = blobs.get('scripts/deploy/desktop-release-environment.schema.json')
    need(type(raw) is bytes and 0 < len(raw) <= 16384, 'desktop-environment-source-binding')
    def unique(pairs):
        result = {}
        for key, item in pairs:
            need(key not in result, 'desktop-environment-source-binding')
            result[key] = item
        return result
    schema = json.loads(raw, object_pairs_hook=unique)
    need(type(schema) is dict and type(schema.get('oneOf')) is list and len(schema['oneOf']) == 2,
         'desktop-environment-source-binding')
    candidates = []
    for rule in schema['oneOf']:
        need(type(rule) is dict and rule.get('type') == 'object' and rule.get('additionalProperties') is False
             and type(rule.get('properties')) is dict and set(rule.get('required', ())) == set(rule['properties']),
             'desktop-environment-source-binding')
        expected = {key: descriptor['const'] for key, descriptor in rule['properties'].items()}
        if (set(value) == set(expected) and all(type(value[key]) is type(item) and value[key] == item
                                              for key, item in expected.items())):
            candidates.append(expected)
    need(len(candidates) == 1 and candidates[0].get('environment') in ('dev', 'staging'),
         'desktop-environment-source-binding')
    DESKTOP_ENVIRONMENT = candidates[0]

def configure_windows_archive_proofs(value, owned):
    global WINDOWS_CLI_MEMBERS, WINDOWS_CLI_VENDOR_PINS, WINDOWS_OPENSSH_ARCHIVE_SHA
    WINDOWS_CLI_MEMBERS, WINDOWS_CLI_VENDOR_PINS, WINDOWS_OPENSSH_ARCHIVE_SHA = frozenset(), {}, None
    WINDOWS_VERIFIED_CLI_ARCHIVES.clear()
    members = value.get('windowsDesktopCliMembers')
    if members is None:
        need('windowsDesktopCliMembers' not in value and WINDOWS_OPENSSH_PINS_PATH not in owned and
             WINDOWS_CLI_PINS_PATH not in owned, 'source-blob-proof')
        return
    need(WINDOWS_DESKTOP_SIGNED and type(members) is list and 1 <= len(members) <= 256 and
         all(type(name) is str and 0 < len(name) <= 256 and
             re.fullmatch(r'(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_.-]+', name) for name in members) and
         members == sorted(set(members)) and 'package.json' in members, 'source-blob-proof')
    pins = json.loads(owned[WINDOWS_CLI_PINS_PATH])
    need(type(pins) is dict and set(pins) == {'kind', 'packages'} and
         pins['kind'] == 'aglit-cli-bootstrap-vendors-v1' and type(pins['packages']) is dict and
         1 <= len(pins['packages']) <= 64 and 'npm' in pins['packages'], 'source-blob-proof')
    for package, row in pins['packages'].items():
        need(re.fullmatch(public_npm.PACKAGE, package) and type(row) is dict and
             set(row) == {'version', 'integrity'} and
             type(row['version']) is str and re.fullmatch(public_npm.VERSION, row['version']) and
             type(row['integrity']) is str and re.fullmatch(r'sha512-[A-Za-z0-9+/]{86}==', row['integrity']),
             'source-blob-proof')
    openssh = re.findall(rb"sshArchive:\{name:'OpenSSH-Win64\.zip',sha256:'([a-f0-9]{64})'\}",
                         owned[WINDOWS_OPENSSH_PINS_PATH])
    need(len(openssh) == 1, 'source-blob-proof')
    WINDOWS_CLI_MEMBERS = frozenset(members)
    WINDOWS_CLI_VENDOR_PINS = pins['packages']
    WINDOWS_OPENSSH_ARCHIVE_SHA = openssh[0].decode('ascii')


def read_source_input(raw, source):
    """Only the trusted parent supplies these exact-source blobs; no credentials."""
    need(type(raw) is bytes and 0 < len(raw) <= 16 * 1024**2, 'source-blob-proof')
    def unique(pairs):
        value = {}
        for key, item in pairs:
            need(key not in value, 'source-blob-proof')
            value[key] = item
        return value
    try:
        value = json.loads(raw, object_pairs_hook=unique)
        expected = set(owned_source_paths())
        optional = set(public_renderer.OPTIONAL_SOURCE_PATHS) | {'scripts/deploy/desktop-release-environment.schema.json', 'packages/root-workspace/src/tools/custom_web_microsoft_365/actions/generated/impl.ts', 'packages/root-workspace/src/tools/custom_web_gmail/actions/generated/impl.ts', 'packages/root-workspace/skills/aglit-connect-devices/references/connection-guide.md', 'packages/root-workspace/skills/agentic-dev-swarm/SKILL.md', 'packages/desktop-app/api/src/routers/workspaces-router.ts', 'packages/desktop-app/api/src/services/provider/model-proxy-token.ts', 'packages/desktop-app/api/src/services/chat/managed-invitation-team.ts', 'packages/chrome-extension/codex-background.js', 'packages/chrome-extension/chunks/sentry-DA6_M-2w.js'}
        environment = value.get('aglitDesktopEnvironment')
        if type(environment) is dict and environment.get('environment') in ('dev', 'staging'):
            suffix = 'icns' if TARGET_PLATFORM == 'mac' else 'ico'
            optional.add(f"assets/icons/icon-{environment['environment']}.{suffix}")
        if TARGET_PLATFORM == 'mac':
            optional.add(public_cua.SOURCE_PATH)
        if TARGET_PLATFORM in ('mac', 'win'):
            optional.update(oauth_proxy().SOURCE_PATHS)
        if WINDOWS_DESKTOP_SIGNED:
            optional.update((WINDOWS_CLI_PINS_PATH, WINDOWS_OPENSSH_PINS_PATH))
        base_fields = {'kind', 'sourceCommit', 'lock', 'builderPatch', 'owned', 'privacy'}
        need(type(value) is dict and base_fields <= set(value) <=
             base_fields | {'aglitDesktopEnvironment', 'windowsDesktopCliMembers'} and
             value['kind'] == 'aglit-release-inspection-sources-v3' and value['sourceCommit'] == source and
             type(value['owned']) is dict and expected <= set(value['owned']) <= expected | optional, 'source-blob-proof')
        configure_privacy(value['privacy'])
        def decode(text, maximum):
            need(type(text) is str and 0 < len(text) <= (maximum + 2) // 3 * 4, 'source-blob-proof')
            data = base64.b64decode(text, validate=True)
            need(0 < len(data) <= maximum and base64.b64encode(data).decode() == text, 'source-blob-proof')
            return data
        owned = {name: decode(text, 2 * 1024**2) for name, text in value['owned'].items()}
        configure_windows_archive_proofs(value, owned)
        return decode(value['lock'], 4 * 1024**2), (decode(value['builderPatch'], 65536) if value['builderPatch'] is not None else None), owned
    except Exception:
        raise Rejected('source-blob-proof') from None


def configure_source(source, lock_bytes=None, owned_blobs=None, builder_patch=None):
    """Bind npm proof to the actual release source, never the verifier's lock."""
    global SOURCE_PATCH_BYTES, SOURCE_COMMIT, NPM_PROVENANCE, CODEX_WINDOWS_PROVENANCE, CODEX_MACOS_PROVENANCE, SDK_PROVENANCE, SOURCE_LOCK_BYTES, OWNED_SOURCE_PROVENANCE, API_ROUTE_PROVENANCE, TECHNICAL_LITERAL_PROVENANCE, RENDERER_LITERAL_PROVENANCE, SDK_SOURCE_BLOBS, DOTNET_SOURCE_BLOBS, OAUTH_PROXY_SOURCE_BLOBS, ICON_SOURCE_BLOB, TRAY_SOURCE_BLOB, WINDOWS_ICON_SOURCE_BLOB
    NPM_PROVENANCE = None
    CODEX_WINDOWS_PROVENANCE = None
    CODEX_MACOS_PROVENANCE = None
    SDK_PROVENANCE = None
    SOURCE_LOCK_BYTES = None
    OWNED_SOURCE_PROVENANCE = None
    API_ROUTE_PROVENANCE = None
    TECHNICAL_LITERAL_PROVENANCE = None
    RENDERER_LITERAL_PROVENANCE = None
    SDK_SOURCE_BLOBS = None
    DOTNET_SOURCE_BLOBS = None
    OAUTH_PROXY_SOURCE_BLOBS = None
    ICON_SOURCE_BLOB = None
    WINDOWS_ICON_SOURCE_BLOB = None
    TRAY_SOURCE_BLOB = None
    global CODEX_COMPUTER_USE_PIN
    CODEX_COMPUTER_USE_PIN = None
    PUBLIC_BYTE_PREFIXES.clear()
    PUBLIC_BYTE_RANGES.clear()
    need(isinstance(source, str) and re.fullmatch('[a-f0-9]{40}', source), 'source-lock-proof')
    if lock_bytes is None:
        # Native guest callers have the admitted source object locally. GitHub
        # publishers supply the authenticated exact-source blob on stdin instead;
        # the inspector never receives repository credentials.
        lock_bytes = release_source_blob(source, 'pnpm-lock.yaml', 4 * 1024**2)
        builder_patch = release_source_blob(source, 'patches/app-builder-lib@26.15.3.patch', 65536) if TARGET_PLATFORM == 'win' else None
        owned_blobs = {name: release_source_blob(source, name, 2 * 1024**2)
                       for name in owned_source_paths()}
        repo = pathlib.Path(__file__).resolve().parents[2]
        for name in ('packages/root-workspace/src/tools/custom_web_microsoft_365/actions/generated/impl.ts', 'packages/root-workspace/src/tools/custom_web_gmail/actions/generated/impl.ts', 'packages/root-workspace/skills/aglit-connect-devices/references/connection-guide.md', 'packages/root-workspace/skills/agentic-dev-swarm/SKILL.md', 'packages/desktop-app/api/src/routers/workspaces-router.ts', 'packages/desktop-app/api/src/services/provider/model-proxy-token.ts', 'packages/desktop-app/api/src/services/chat/managed-invitation-team.ts', 'packages/chrome-extension/codex-background.js', 'packages/chrome-extension/chunks/sentry-DA6_M-2w.js', *public_renderer.OPTIONAL_SOURCE_PATHS, *((public_cua.SOURCE_PATH,) if TARGET_PLATFORM == 'mac' else ())):
            found = subprocess.run(['git', '--no-replace-objects', '-C', str(repo),
                'ls-tree', '-z', source, '--', name], stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30)
            need(found.returncode == 0, 'source-blob-proof')
            if found.stdout:
                owned_blobs[name] = release_source_blob(source, name, 2 * 1024**2)
        if TARGET_PLATFORM in ('mac', 'win'):
            repo = pathlib.Path(__file__).resolve().parents[2]
            for name in oauth_proxy().SOURCE_PATHS:
                found = subprocess.run(['git', '--no-replace-objects', '-C', str(repo),
                    'ls-tree', '-z', source, '--', name], stdin=subprocess.DEVNULL,
                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30)
                need(found.returncode == 0, 'source-blob-proof')
                if found.stdout:
                    owned_blobs[name] = release_source_blob(source, name, 65536)
    CODEX_COMPUTER_USE_PIN = owned_blobs.get(public_cua.SOURCE_PATH) if owned_blobs is not None else None
    need(type(lock_bytes) is bytes and 0 < len(lock_bytes) <= 4 * 1024**2, 'source-lock-proof')
    try:
        npm_provenance = public_npm.Provenance(lock_bytes,
            mac_native_source=public_vendor.macho_source_record if TARGET_PLATFORM == 'mac' else None)
    except Exception:
        raise Rejected('source-lock-proof') from None
    owned_provenance = None
    if owned_blobs is not None:
        try:
            spec = importlib.util.spec_from_file_location('release_public_owned',
                pathlib.Path(__file__).with_name('public_owned_source_occurrences.py'))
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            owned_provenance = module.Provenance(source, {name: owned_blobs[name] for name in OWNED_OCCURRENCE_PATHS})
        except Exception:
            raise Rejected('source-blob-proof') from None
    route_provenance = None
    if owned_blobs is not None and all(name in owned_blobs for name in ROUTE_SCHEMA_PATHS):
        try:
            spec = importlib.util.spec_from_file_location('release_public_api_routes',
                pathlib.Path(__file__).with_name('public_api_route_provenance.py'))
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            route_provenance = module.Provenance(source, {name: owned_blobs[name] for name in ROUTE_SCHEMA_PATHS})
        except Exception:
            raise Rejected('source-api-route-proof') from None
    technical_provenance = None
    if owned_blobs is not None and all(name in owned_blobs for name in OWNED_SOURCE_PATHS):
        try:
            spec = importlib.util.spec_from_file_location('release_public_technical_literals',
                pathlib.Path(__file__).with_name('public_technical_literal_provenance.py'))
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            technical_provenance = module.Provenance(source, {name: owned_blobs[name] for name in module.SOURCE_PATHS + module.OPTIONAL_SOURCE_PATHS if name in owned_blobs})
        except Exception:
            raise Rejected('source-technical-literal-proof') from None
    if owned_blobs is not None and all(name in owned_blobs for name in public_renderer.SOURCE_PATHS):
        try:
            RENDERER_LITERAL_PROVENANCE = public_renderer.Provenance(
                source, {name: owned_blobs[name] for name in
                         public_renderer.SOURCE_PATHS + public_renderer.OPTIONAL_SOURCE_PATHS
                         if name in owned_blobs})
        except Exception:
            raise Rejected('source-renderer-literal-proof') from None
    environment = DESKTOP_ENVIRONMENT['environment'] if DESKTOP_ENVIRONMENT else None
    if TARGET_PLATFORM == 'win':
        need(type(owned_blobs) is dict and type(owned_blobs.get('assets/icons/icon.ico')) is bytes, 'source-icon-proof')
        WINDOWS_ICON_SOURCE_BLOB = owned_blobs.get(f'assets/icons/icon-{environment}.ico', owned_blobs['assets/icons/icon.ico'])
        need(type(owned_blobs.get(TRAY_SOURCE_PATH)) is bytes and 0 < len(owned_blobs[TRAY_SOURCE_PATH]) <= 2 * 1024**2 and
             owned_blobs[TRAY_SOURCE_PATH].startswith(b'\x89PNG\r\n\x1a\n'), 'source-tray-proof')
        TRAY_SOURCE_BLOB = owned_blobs[TRAY_SOURCE_PATH]
    OAUTH_PROXY_SOURCE_BLOBS = {name: owned_blobs[name] for name in oauth_proxy().SOURCE_PATHS
                              if owned_blobs is not None and name in owned_blobs}
    if TARGET_PLATFORM == 'mac':
        need(type(owned_blobs) is dict and type(owned_blobs.get(ICON_SOURCE_PATH)) is bytes, 'source-icon-proof')
        ICON_SOURCE_BLOB = owned_blobs.get(f'assets/icons/icon-{environment}.icns', owned_blobs[ICON_SOURCE_PATH])
        need(type(owned_blobs.get(TRAY_SOURCE_PATH)) is bytes, 'source-tray-proof')
        TRAY_SOURCE_BLOB = owned_blobs[TRAY_SOURCE_PATH]
        try:
            need(type(owned_blobs) is dict and all(name in owned_blobs for name in SDK_SOURCE_PATHS),
                 'public-sdk-proof-unavailable')
            spec = importlib.util.spec_from_file_location('release_public_sdk',
                pathlib.Path(__file__).with_name('public_sdk_provenance.py'))
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            SDK_PROVENANCE = module.Provenance(source, {name: owned_blobs[name] for name in SDK_SOURCE_PATHS}, public_sdk)
        except Exception:
            raise Rejected('public-sdk-proof-unavailable') from None
    if owned_blobs is not None:
        need(all(name in owned_blobs and type(owned_blobs[name]) is bytes
                 and 0 < len(owned_blobs[name]) <= 2 * 1024**2
                 for name in public_sdk.SOURCE_PATHS + public_dotnet.SOURCE_PATHS), 'source-blob-proof')
        SDK_SOURCE_BLOBS = {name: owned_blobs[name] for name in public_sdk.SOURCE_PATHS}
        DOTNET_SOURCE_BLOBS = {name: owned_blobs[name] for name in public_dotnet.SOURCE_PATHS}
    TECHNICAL_LITERAL_PROVENANCE = technical_provenance
    API_ROUTE_PROVENANCE = route_provenance
    NPM_PROVENANCE = npm_provenance
    SOURCE_LOCK_BYTES = lock_bytes
    public_vendor.configure_source_lock(lock_bytes)
    need(TARGET_PLATFORM != 'win' or type(builder_patch) is bytes and 0 < len(builder_patch) <= 65536, 'source-blob-proof')
    SOURCE_PATCH_BYTES, SOURCE_COMMIT = builder_patch, source
    OWNED_SOURCE_PROVENANCE = owned_provenance




def inspect_codex_macos_entry(name, stream, length):
    global CODEX_MACOS_PROVENANCE
    logical = name.removeprefix('Aglit AI.app/')
    root = 'Contents/Resources/app.asar.unpacked/node_modules/@openai/codex-darwin-arm64/'
    if TARGET_PLATFORM != 'mac' or not logical.startswith(root):
        return None
    try:
        if CODEX_MACOS_PROVENANCE is None:
            spec = importlib.util.spec_from_file_location('release_public_codex_macos',
                pathlib.Path(__file__).with_name('public_codex_macos_provenance.py'))
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            CODEX_MACOS_PROVENANCE = module.Provenance(SOURCE_LOCK_BYTES)
        if not CODEX_MACOS_PROVENANCE.applies(logical, TARGET_PLATFORM):
            return None
        need(count < MAX_ENTRIES and 0 < length <= MAX_FILE and total + length <= MAX_TOTAL,
             'inspection-budget')
        with tempfile.TemporaryFile() as saved:
            digest, copied = hashlib.sha256(), 0
            while chunk := stream.read(1024 * 1024):
                copied += len(chunk)
                need(copied <= length, 'entry-size')
                saved.write(chunk)
                digest.update(chunk)
            need(copied == length, 'entry-size')
            saved.seek(0)
            prefix = CODEX_MACOS_PROVENANCE.admitted_prefix(logical, saved, length,
                digest.hexdigest(), TARGET_PLATFORM, public_vendor.macho_prefix)
            saved.seek(0)
            result = scan_stream(saved, length, prefix)
            need(result == digest.hexdigest(), 'entry-size')
            PUBLIC_BYTE_PREFIXES[(name, length, result)] = prefix
            return result
    except Rejected:
        raise
    except Exception:
        raise Rejected('public-codex-macos-proof-unavailable') from None

def inspect_portable_git_entry(name, stream, length):
    # Native qualification remains separate. Only exact source-proven email
    # intervals in the three reviewed unchanged executables are classified here.
    global PORTABLE_GIT_PROVENANCE
    logical = name.removeprefix('Aglit AI.app/')
    root = 'Contents/Resources/app.asar.unpacked/dist-electron/runtime/git/'
    names = {root + leaf for leaf in ('bin/git', 'libexec/git-core/git-remote-http',
                                     'libexec/git-core/git-remote-https')}
    if TARGET_PLATFORM != 'mac' or logical not in names:
        return None
    need(0 < length <= 8 * 1024**2 and count < MAX_ENTRIES
         and total + length <= MAX_TOTAL, 'inspection-budget')
    body = stream.read(length + 1)
    need(type(body) is bytes and len(body) == length, 'entry-size')
    try:
        if PORTABLE_GIT_PROVENANCE is None:
            spec = importlib.util.spec_from_file_location('release_public_portable_git',
                    pathlib.Path(__file__).with_name('public_portable_git_source_ranges.py'))
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            PORTABLE_GIT_PROVENANCE = module.Provenance()
        ranges = PORTABLE_GIT_PROVENANCE.ranges(logical, body, TARGET_PLATFORM)
    except Exception:
        raise Rejected('public-portable-git-source-proof') from None
    # Every non-email rule sees the ORIGINAL bytes and all original encodings,
    # including findings that cross an email interval. Only then classify the
    # proven email spans; generic scanner and Windows behavior stay unchanged.
    carry = b''
    for start in range(0, length, 1024 * 1024):
        window = carry + body[start:start + 1024 * 1024]
        views = private_data_views(window)
        for index, view in enumerate(views):
            if any(view == previous for previous in views[:index]):
                continue
            for category, pattern in RULES:
                if category != 'email-address':
                    need(pattern.search(view) is None, category)
        carry = window[-4096:]
    digest = scan_stream(io.BytesIO(body), length, public_ranges=ranges)
    if ranges:
        PUBLIC_BYTE_RANGES[(name, length, digest)] = ranges
    return digest

def inspect_tray_entry(name, stream, length):
    if TARGET_PLATFORM == 'win':
        if name != WINDOWS_TRAY_MEMBER:
            return None, None
        need(type(TRAY_SOURCE_BLOB) is bytes and 0 < length == len(TRAY_SOURCE_BLOB) <= 2 * 1024**2 and
             count < MAX_ENTRIES and total + length <= MAX_TOTAL, 'public-tray-source-proof')
        body = stream.read(length + 1)
        need(type(body) is bytes and body == TRAY_SOURCE_BLOB, 'public-tray-source-proof')
        # The fixed retina filename is public; every actual image byte retains
        # the original privacy rules, after exact same-source byte comparison.
        return scan_stream(io.BytesIO(body), length), None
    if TARGET_PLATFORM != 'mac' or name not in (
            'Aglit AI.app/Contents/Resources/assets/icons/aglit-trayTemplate@2x.png',
            'Contents/Resources/assets/icons/aglit-trayTemplate@2x.png',
            'Aglit AI.app/Contents/_CodeSignature/CodeResources',
            'Contents/_CodeSignature/CodeResources'):
        return None, None
    module = tray_resource()
    if name in module.SEAL_NAMES and length > 2 * 1024**2:
        return None, None
    need(0 < length <= 2 * 1024**2 and count < MAX_ENTRIES and total + length <= MAX_TOTAL, 'inspection-budget')
    body = stream.read(length + 1)
    need(type(body) is bytes and len(body) == length, 'entry-size')
    if name in module.SEAL_NAMES and module.RESOURCE_KEY.encode() not in body:
        return None, body
    ranges = []
    try:
        if name in module.RESOURCE_NAMES:
            module.resource(SOURCE_COMMIT, TRAY_SOURCE_BLOB, body)
        else:
            ranges = module.ranges(SOURCE_COMMIT, TRAY_SOURCE_BLOB, body)
    except Exception:
        raise Rejected('public-tray-source-proof') from None
    # The email-only key classification must not hide another category which
    # overlaps a key span, nor any UTF-16 or escaped representation.
    if ranges:
        carry = b''
        for start in range(0, length, 1024 * 1024):
            window = carry + body[start:start + 1024 * 1024]
            for view in private_data_views(window):
                for category, pattern in RULES:
                    if category != 'email-address':
                        need(pattern.search(view) is None, category)
            carry = window[-4096:]
    digest = scan_stream(io.BytesIO(body), length, public_ranges=ranges)
    if ranges:
        PUBLIC_BYTE_RANGES[(name, length, digest)] = ranges
    return digest, None


def inspect_icon_entry(name, stream, length):
    # Only the exact copied, selected-source public icon has one compressed-data
    # coincidence. This is not an image-wide or IDAT-wide privacy exemption.
    if TARGET_PLATFORM != 'mac' or name not in (
            application_name() + '/Contents/Resources/icon.icns',
            'Contents/Resources/icon.icns', '.VolumeIcon.icns'):
        return None
    need(0 < length <= 2 * 1024**2 and count < MAX_ENTRIES and
         total + length <= MAX_TOTAL, 'inspection-budget')
    body = stream.read(length + 1)
    need(type(body) is bytes and len(body) == length, 'entry-size')
    try:
        spec = importlib.util.spec_from_file_location('release_public_icon',
            pathlib.Path(__file__).with_name('public_icns_provenance.py'))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        ranges = module.ranges(SOURCE_COMMIT, ICON_SOURCE_BLOB, body)
    except Exception:
        raise Rejected('public-icon-source-proof') from None
    # Every other privacy category sees original bytes in every representation,
    # including findings that overlap the one proved email interval.
    carry = b''
    for start in range(0, length, 1024 * 1024):
        window = carry + body[start:start + 1024 * 1024]
        views = private_data_views(window)
        for index, view in enumerate(views):
            if any(view == previous for previous in views[:index]):
                continue
            for category, pattern in RULES:
                if category != 'email-address':
                    need(pattern.search(view) is None, category)
        carry = window[-4096:]
    digest = scan_stream(io.BytesIO(body), length, public_ranges=ranges)
    PUBLIC_BYTE_RANGES[(name, length, digest)] = ranges
    return digest


def inspect_owned_entry(name, stream, length):
    # A Mac ZIP has the one fixed application root; native directory inspection
    # starts at Contents. Both resolve to the verifier's closed logical member.
    logical = name.removeprefix('Aglit AI.app/') if TARGET_PLATFORM == 'mac' else name
    fixed_member = (OWNED_SOURCE_PROVENANCE is not None and OWNED_SOURCE_PROVENANCE.applies(logical, TARGET_PLATFORM)
                    or TECHNICAL_LITERAL_PROVENANCE is not None and TECHNICAL_LITERAL_PROVENANCE.applies(logical, TARGET_PLATFORM)
                    or RENDERER_LITERAL_PROVENANCE is not None and RENDERER_LITERAL_PROVENANCE.applies(logical, TARGET_PLATFORM)
                    or NPM_PROVENANCE is not None and public_npm.copied_literal_member(logical, TARGET_PLATFORM)
                    or SDK_PROVENANCE is not None and SDK_PROVENANCE.applies(logical, TARGET_PLATFORM)
                    or public_sdk.applies(logical, TARGET_PLATFORM))
    api_member = API_ROUTE_PROVENANCE is not None and API_ROUTE_PROVENANCE.applies(logical, TARGET_PLATFORM)
    if not fixed_member and not api_member:
        return None
    need(0 < length <= 64 * 1024**2 and count < MAX_ENTRIES and total + length <= MAX_TOTAL,
         'inspection-budget')
    body = stream.read(length + 1)
    need(type(body) is bytes and len(body) == length, 'entry-size')
    if (SDK_PROVENANCE is not None and SDK_PROVENANCE.applies(logical, TARGET_PLATFORM) or
            TECHNICAL_LITERAL_PROVENANCE is not None and
            TECHNICAL_LITERAL_PROVENANCE.requires_original_non_email_scan(logical, TARGET_PLATFORM)):
        # Email-only SDK and generated-schema proofs leave other categories on original
        # bytes in every representation before any email span is masked.
        views = private_data_views(body)
        for index, view in enumerate(views):
            if any(view == earlier for earlier in views[:index]):
                continue
            for category, pattern in RULES:
                if category != 'email-address':
                    for found in pattern.finditer(view):
                        # Require the complete source-bound virtual URI description.
                        # Every other original non-email finding still rejects.
                        proof = (TECHNICAL_LITERAL_PROVENANCE.prove(
                            logical, view, found.start(), found.end(), category, TARGET_PLATFORM)
                            if category == 'developer-profile' and
                            TECHNICAL_LITERAL_PROVENANCE is not None else None)
                        need(proof is not None and proof['role'] == 'mobile-workspace-preview-uri', category)
    ranges, matches = [], 0
    for category, pattern in RULES:
        if category not in ('email-address', 'private-key', 'developer-profile', 'access-token'):
            continue
        for found in pattern.finditer(body):
            matches += 1
            need(matches <= MAX_ENTRIES, 'inspection-budget')
            proof = (OWNED_SOURCE_PROVENANCE.prove(logical, body, found.start(), found.end(),
                                                  category, TARGET_PLATFORM)
                     if OWNED_SOURCE_PROVENANCE is not None else None)
            if proof is None and API_ROUTE_PROVENANCE is not None:
                proof = API_ROUTE_PROVENANCE.prove(logical, body, found.start(), found.end(),
                                                   category, TARGET_PLATFORM)
            if proof is None and TECHNICAL_LITERAL_PROVENANCE is not None:
                proof = TECHNICAL_LITERAL_PROVENANCE.prove(logical, body, found.start(), found.end(),
                                                           category, TARGET_PLATFORM)
            if proof is None and RENDERER_LITERAL_PROVENANCE is not None:
                proof = RENDERER_LITERAL_PROVENANCE.prove(logical, body, found.start(), found.end(),
                                                          category, TARGET_PLATFORM)
            if proof is None and SDK_PROVENANCE is not None:
                proof = SDK_PROVENANCE.prove(logical, body, found.start(), found.end(),
                                              category, TARGET_PLATFORM)
            if proof is None and public_sdk.applies(logical, TARGET_PLATFORM):
                try:
                    sdk_role = public_sdk.prove(logical, category, body, found.start(), found.end(),
                                                SOURCE_COMMIT, SDK_SOURCE_BLOBS, TARGET_PLATFORM)
                except public_sdk.ProofUnavailable:
                    raise Rejected('public-sdk-source-proof-unavailable') from None
                if sdk_role is not None:
                    need(type(sdk_role) is str and sdk_role, 'public-source-ranges')
                    proof = {'role': sdk_role}
            if proof is None and NPM_PROVENANCE is not None:
                try:
                    proof = NPM_PROVENANCE.prove_copied_literal(logical, body, found.start(), found.end(),
                                                               category, TARGET_PLATFORM)
                except public_npm.ProofUnavailable:
                    raise Rejected('public-npm-proof-unavailable') from None
            if proof:
                begin, finish = proof.get('maskStart', found.start()), proof.get('maskEnd', found.end())
                need(type(begin) is int and type(finish) is int and
                     found.start() <= begin < finish <= found.end(), 'public-source-ranges')
                ranges.append((begin, finish))
    digest = scan_stream(io.BytesIO(body), length, public_ranges=ranges)
    if ranges:
        PUBLIC_BYTE_RANGES[(name, length, digest)] = ranges
    return digest


def inspect_oauth_proxy_entry(name, stream, length):
    need(count < MAX_ENTRIES and 0 < length <= 128 * 1024**2 and total + length <= MAX_TOTAL,
         'inspection-budget')
    body = stream.read(length + 1)
    need(type(body) is bytes and len(body) == length, 'entry-size')
    module = oauth_proxy()
    try:
        prefix = module.admitted_prefix(name, body, SOURCE_COMMIT,
                                        OAUTH_PROXY_SOURCE_BLOBS, TARGET_PLATFORM)
    except module.ProofUnavailable:
        held = io.BytesIO(body)
        table = proven_windows_copy(held, length, lambda size, digest:
            size == 73961472 and digest == module.WINDOWS_EXECUTABLE_SHA256)
        if table is None or name != module.WINDOWS_ROOT + 'cli-proxy-api.exe':
            raise Rejected('public-oauth-proxy-proof-unavailable') from None
        start, _, _, checksum, security = table
        original = bytearray(body[:73961472])
        original[checksum:checksum + 4] = b'\0' * 4
        original[security:security + 8] = b'\0' * 8
        try:
            module.admitted_prefix(name, bytes(original), SOURCE_COMMIT, OAUTH_PROXY_SOURCE_BLOBS, TARGET_PLATFORM)
        except module.ProofUnavailable:
            raise Rejected('public-oauth-proxy-proof-unavailable') from None
        held.seek(0)
        return scan_windows_desktop_pe(held, length, start, (), require_signature=True)
    # Only independently pinned public code/license bytes are classified public.
    # Every changed Apple signature byte still passes all normal private rules.
    digest = scan_stream(io.BytesIO(body), length, public_prefix=prefix)
    PUBLIC_BYTE_PREFIXES[(name, length, digest)] = prefix
    return digest


def inspect_dotnet_entry(name, stream, length):
    if not public_dotnet.applies(name, TARGET_PLATFORM):
        return None
    need(count < MAX_ENTRIES and 0 < length <= MAX_FILE and total + length <= MAX_TOTAL,
         'inspection-budget')
    # Retain one actual occurrence. Component proof covers only structural public
    # CodeView spans; every authored byte and every other representation is scanned.
    with tempfile.TemporaryFile() as saved:
        copied, held_digest = 0, hashlib.sha256()
        while chunk := stream.read(1024 * 1024):
            copied += len(chunk)
            need(copied <= length, 'entry-size')
            saved.write(chunk)
            held_digest.update(chunk)
        need(copied == length, 'entry-size')
        table = pe_certificate_table(saved, length, require_well_formed=True) if WINDOWS_DESKTOP_SIGNED else None
        saved.seek(0)
        try:
            ranges = public_dotnet.proved_ranges(name, saved, length, SOURCE_COMMIT,
                                                  DOTNET_SOURCE_BLOBS, TARGET_PLATFORM,
                                                  certificate_start=table[0] if table is not None else None)
        except public_dotnet.ProofUnavailable:
            raise Rejected('public-dotnet-component-proof-unavailable') from None
        need(type(ranges) in (tuple, list) and len(ranges) == 6, 'public-source-ranges')
        saved.seek(0)
        digest = (scan_windows_desktop_pe(saved, length, 0, ranges, require_signature=True)
                  if table is not None else scan_stream(saved, length, public_ranges=ranges))
        need(digest == held_digest.hexdigest(), 'entry-size')
        PUBLIC_BYTE_RANGES[(name, length, digest)] = ranges
        return digest


def inspect_npm_entry(name, stream, length, force_public=False):
    # Keep potential signed package members for an exact immutable origin
    # comparison if ordinary byte inspection rejects a private pattern.
    retain = TARGET_PLATFORM == 'mac' or (WINDOWS_DESKTOP_SIGNED and
        name.lower().endswith(('.exe', '.dll', '.node', '.pyd', '.sys')))
    with (tempfile.TemporaryFile() if retain else contextlib.nullcontext()) as saved:
        class Recorded:
            def __init__(self):
                self.seen, self.digest = 0, hashlib.sha256()
            def read(self, size=-1):
                chunk = stream.read(size)
                self.seen += len(chunk)
                need(self.seen <= length, 'entry-size')
                self.digest.update(chunk)
                if retain:
                    saved.write(chunk)
                return chunk
        held = Recorded()
        reason = (public_name_reason(name) or 'unsupported-embedded-archive') if force_public else None
        try:
            digest = scan_stream(held, length)
            if not force_public:
                return digest
        except Rejected as error:
            if str(error) not in {category for category, _ in RULES}:
                raise
            reason = str(error)
        while held.read(1024 * 1024):
            pass
        need(held.seen == length, 'entry-size')
        digest = held.digest.hexdigest()
        if TARGET_PLATFORM == 'mac':
            # Prefer the existing complete public-member proof when unchanged.
            try:
                require_exact_public_file(name, length, digest, reason)
                return digest
            except Rejected as error:
                if str(error) != reason:
                    raise
            saved.seek(0)
            try:
                prefix = NPM_PROVENANCE.prove_native_prefix(name, saved, length, digest,
                    TARGET_PLATFORM, public_vendor.macho_prefix)
            except public_npm.ProofUnavailable:
                raise Rejected('public-npm-proof-unavailable') from None
            if prefix is not None:
                saved.seek(0)
                # Charge the repeated verification to the existing budgets too;
                # every actual Apple-signature byte still passes every rule.
                result = scan_stream(saved, length, prefix)
                need(result == digest, 'entry-size')
                PUBLIC_BYTE_PREFIXES[(name, length, result)] = prefix
                return result
        if TARGET_PLATFORM == 'mac':
            saved.seek(0)
            try:
                ranges = NPM_PROVENANCE.prove_native_profile_ranges(
                    name, saved, length, TARGET_PLATFORM, public_vendor.macho_universal_profile_ranges)
            except Exception:
                raise Rejected('public-native-profile-proof-unavailable') from None
            if ranges:
                saved.seek(0)
                result = scan_stream(saved, length, public_ranges=ranges)
                need(result == digest, 'entry-size')
                PUBLIC_BYTE_RANGES[(name, length, result)] = ranges
                return result
        if WINDOWS_DESKTOP_SIGNED and saved is not None and not public_name_reason(name):
            table = proven_windows_copy(saved, length, lambda size, sha: prove_exact_public_file(name, size, sha))
            if table is not None:
                saved.seek(0)
                result = scan_windows_desktop_pe(saved, length, table[0], (), require_signature=True)
                need(result == digest, 'entry-size')
                return result
        require_exact_public_file(name, length, digest, reason)
        # scan_stream already counted the full logical entry against both budgets.
        return digest


def prove_exact_public_file(name, length, digest):
    try:
        proof = NPM_PROVENANCE.prove(name, length, digest)
    except public_npm.ProofUnavailable:
        raise Rejected('public-npm-proof-unavailable') from None
    if proof is None and TARGET_PLATFORM == 'win' and name.startswith(
            'resources/app.asar.unpacked/node_modules/@openai/codex-win32-x64/'):
        # The fixed alias helper joins this release's wrapper, optional alias,
        # platform package SRI and exact whole member. The prefix only selects
        # the verifier; it never grants a package or filename exemption.
        global CODEX_WINDOWS_PROVENANCE
        try:
            if CODEX_WINDOWS_PROVENANCE is None:
                spec = importlib.util.spec_from_file_location('release_public_codex_windows',
                    pathlib.Path(__file__).with_name('public_codex_windows_provenance.py'))
                module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(module)
                CODEX_WINDOWS_PROVENANCE = module.Provenance(SOURCE_LOCK_BYTES)
            proof = CODEX_WINDOWS_PROVENANCE.prove(name, length, digest, TARGET_PLATFORM)
        except Exception:
            raise Rejected('public-codex-windows-proof-unavailable') from None
    return proof


def require_exact_public_file(name, length, digest, reason):
    need(prove_exact_public_file(name, length, digest) is not None, reason)
    PUBLIC_BYTE_PREFIXES[(name, length, digest)] = length


def public_name_reason(name):
    parts = name.rstrip('/').split('/')
    if any(part.casefold() == 'cookies' for part in parts):
        return 'private-resource-path'
    if RULES[0][1].search(name.encode()):
        return 'email-address'
    return None


def tray_resource():
    spec = importlib.util.spec_from_file_location('release_public_tray',
        pathlib.Path(__file__).with_name('public_tray_resource_provenance.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def tray_name_sources(name):
    if TARGET_PLATFORM == 'win':
        if name != WINDOWS_TRAY_MEMBER:
            return []
        need(type(TRAY_SOURCE_BLOB) is bytes and 0 < len(TRAY_SOURCE_BLOB) <= 2 * 1024**2 and
             TRAY_SOURCE_BLOB.startswith(b'\x89PNG\r\n\x1a\n'), 'public-tray-source-proof')
        return [{'kind': 'file', 'sourceCommit': SOURCE_COMMIT, 'sourcePath': TRAY_SOURCE_PATH,
                 'sourceBlobSha256': hashlib.sha256(TRAY_SOURCE_BLOB).hexdigest()}]
    if TARGET_PLATFORM != 'mac':
        return []
    try:
        return tray_resource().name_sources(name, SOURCE_COMMIT, TRAY_SOURCE_BLOB)
    except Exception:
        raise Rejected('public-tray-source-proof') from None


def public_name_sources(name):
    if NPM_PROVENANCE is None:
        return []
    member = public_npm.package_member(name)
    if public_name_reason(name) == 'private-resource-path':
        # A library implementation directory is not a browser cookie store.
        # Its exact official path AND every shipped file's full bytes must prove.
        if member is None:
            return []
        package, relative = member
        if package == 'npm' and relative.startswith('node_modules/undici/'):
            package, relative = 'undici', relative.removeprefix('node_modules/undici/')
        if package != 'undici' or not (relative == 'lib/web/cookies' or relative.startswith('lib/web/cookies/')):
            return []
    try:
        return NPM_PROVENANCE.path_sources(name)
    except public_npm.ProofUnavailable:
        raise Rejected('public-npm-proof-unavailable') from None

def public_path(name):
    need(isinstance(name, str) and 0 < len(name) <= 2048 and '\\' not in name and not name.startswith('/') and not re.search(r'[\x00-\x1f\x7f:]', name), 'archive-path')
    need(all(part not in ('', '.', '..') for part in name.rstrip('/').split('/')), 'archive-path')
    need(not FORBIDDEN.search(name), 'private-resource-path')
    parts = name.rstrip('/').split('/')
    if TARGET_PLATFORM == 'win':
        try:
            shared_zip.windows_path(name)
        except ValueError:
            raise Rejected('archive-path')
    underlying = [part[2:] if part.startswith('._') else part for part in parts]
    need(not FORBIDDEN.search('/'.join(underlying)), 'private-resource-path')
    states = [part.casefold() for part in underlying if part.casefold() in PRIVATE_STATE_NAMES]
    need(not states or set(states) == {'cookies'} and public_name_sources(name), 'private-resource-path')
    need(not any(part.lower().endswith(('.keychain', '.keychain-db')) for part in underlying),
         'private-resource-path')
    for reason, pattern in RULES:
        need(not pattern.search(name.encode()) or
             reason == 'email-address' and (public_name_sources(name) or tray_name_sources(name)), reason)
    return name

def member_name(name, seen):
    public_path(name)
    key = name.rstrip('/').casefold()
    need(key not in seen and len(seen) < MAX_ENTRIES, 'archive-path-collision')
    seen.add(key)
    return name

def run(args, timeout=120, input_bytes=None):
    options = {'stdin': subprocess.DEVNULL} if input_bytes is None else {'input': input_bytes}
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout, **options)
    need(result.returncode == 0, 'native-verification')
    return result.stdout

def configure_privacy(value):
    global PRIVATE_LITERALS, RULES
    need(type(value) is dict and set(value) == {'version', 'privateLiterals'}
         and value['version'] == 1 and type(value['privateLiterals']) is list
         and 1 <= len(value['privateLiterals']) <= 128
         and all(type(text) is str and 4 <= len(text) <= 256
                 and not any(ord(c) < 32 for c in text) for text in value['privateLiterals'])
         and len({text.casefold() for text in value['privateLiterals']}) == len(value['privateLiterals']),
         'privacy-policy-required')
    private_windows.clear()
    PRIVATE_LITERALS = tuple(text.casefold().encode('utf8') for text in value['privateLiterals'])
    RULES = tuple((name, pattern) for name, pattern in RULES if name != 'private-identity') + (
        ('private-identity', re.compile(b'|'.join(re.escape(text.encode('utf8'))
                                               for text in value['privateLiterals']), re.I)),)


def email_candidate_offsets(view):
    for match in EMAIL_DOMAIN_CANDIDATE.finditer(view):
        at = match.start()
        if (at > 0 and EMAIL_LOCAL_CANDIDATE.match(view, at - 1)
                and view.find(b'.', at + 2, at + 193) >= 0):
            yield at


def has_email_address(view, pattern):
    # Retain the original search windows, including their boundary semantics.
    # Only skip windows that cannot contain any start of an email match.
    offsets = email_candidate_offsets(view)
    candidate = next(offsets, len(view))
    at = view.find(b'@')
    while at >= 0 and candidate < len(view):
        start, end = max(0, at - 128), min(len(view), at + 320)
        while candidate <= start:
            candidate = next(offsets, len(view))
        if candidate < end and pattern.search(view[start:end]):
            return True
        at = view.find(b'@', at + 1)
    return False


def matches_private_data(view, *, check_private_identity=True):
    if check_private_identity and PRIVATE_LITERALS:
        normalized = view.decode('utf8', 'replace').casefold().encode('utf8')
        if any(literal in normalized for literal in PRIVATE_LITERALS):
            return 'private-identity'
    if has_email_address(view, RULES[0][1]):
        return 'email-address'
    lower = view.lower()
    markers = {
        'private-key': b'private key',
        'access-token': (b'gh', b'github_pat_', b'sk-', b'akia', b'asia', b'npm_', b'glpat-', b'aiza', b'eyj'),
        'credential-url': b'://',
        'private-network': b'.ts.net',
        'developer-profile': (b'/users/', b'/home/', b':\\users\\'),
        'private-identity': PRIVATE_LITERALS,
    }
    for reason, pattern in RULES[1:]:
        if reason == 'private-identity' and not check_private_identity:
            continue
        candidates = markers[reason]
        if isinstance(candidates, bytes):
            candidates = (candidates,)
        if any(marker in lower for marker in candidates) and pattern.search(view):
            return reason
    return None

def private_data_views(window):
    def unescape(view):
        return re.sub(rb'\\(?:u00|x)([a-f0-9]{2})', lambda match: bytes([int(match[1], 16)]), view, flags=re.I).replace(b'\\\\', b'\\')

    views = [window, unescape(window)]
    if b'\x00' in window:
        # Decode both byte orders and alignments, preserving NUL separators and
        # malformed code units. Removing every NUL instead concatenates unrelated
        # native C strings into false secrets. Unicode profile names remain intact.
        for offset in (0, 1):
            units = window[offset:]
            units = units[:len(units) // 2 * 2]
            for encoding in ('utf-16-le', 'utf-16-be'):
                decoded = units.decode(encoding, errors='replace').encode('utf-8')
                views.extend((decoded, unescape(decoded)))
    return tuple(views)


# The exact public subject of the reviewed Desktop Developer ID leaf. This grant
# applies only to the private-identity rule inside a native signature's CMS
# certificate set. The original ZIP and mounted DMG bytes must still match.
DEVELOPER_ID_LEAF_SHA256 = '6e7ef8b9b52e82b3bdfba4854289556c46d108cd8e2fc7048b303eea5ce5ea4a'
DEVELOPER_ID_PUBLIC_SUBJECT = {
    b'\x55\x04\x03': b'Developer ID Application: Allen Wang (JXF6MR68Q8)',  # commonName
    b'\x55\x04\x0a': b'Allen Wang',  # organizationName
}
# The temporary Desktop profile publishes exactly these subject fields.
WINDOWS_DESKTOP_PUBLIC_SUBJECT = {
    b'\x55\x04\x03': b'Allen Wang',  # commonName
    b'\x55\x04\x0a': b'Allen Wang',  # organizationName
    b'\x55\x04\x07': b'Glendale',    # localityName
    b'\x55\x04\x08': b'ca',          # stateOrProvinceName
    b'\x55\x04\x06': b'US',          # countryName
}
CMS_SIGNED_DATA_OID = b'\x2a\x86\x48\x86\xf7\x0d\x01\x07\x02'
MACH_O_64 = b'\xcf\xfa\xed\xfe'
FAT_MACH_O = {b'\xca\xfe\xba\xbe': '>IIIII', b'\xca\xfe\xba\xbf': '>IIQQII'}
LC_CODE_SIGNATURE = 0x1d
CS_EMBEDDED_SIGNATURE = 0xfade0cc0
CS_BLOB_WRAPPER = 0xfade0b01
CS_SIGNATURE_SLOT = 0x10000
MAX_CODE_SIGNATURE_BYTES = 16 * 1024**2


def asn1_element(data, start, limit, expected=None, depth=0):
    if start + 2 > limit or depth > 16:
        raise ValueError()
    tag, size = data[start:start + 2]
    if not tag or tag & 0x1f == 0x1f or expected is not None and tag != expected:
        raise ValueError()
    cursor = start + 2
    if size == 0x80:
        # Apple emits BER for the CMS wrappers. Only constructed elements
        # may be indefinite, with a complete end-of-contents marker.
        if not tag & 0x20:
            raise ValueError()
        end = cursor
        while data[end:end + 2] != b'\0\0':
            _, _, end = asn1_element(data, end, limit, depth=depth + 1)
        if end + 2 > limit:
            raise ValueError()
        return cursor, end, end + 2
    if size > 0x80:
        count = size & 0x7f
        if not 0 < count <= 4 or cursor + count > limit or not data[cursor]:
            raise ValueError()
        size = int.from_bytes(data[cursor:cursor + count], 'big')
        cursor += count
        if size < 0x80:
            raise ValueError()
    end = cursor + size
    if end > limit:
        raise ValueError()
    return cursor, end, end


def approved_leaf_subject_ranges(cert, subject, *, exact=False):
    cursor, end, _ = asn1_element(cert, 0, len(cert), 0x30)
    cursor, end, _ = asn1_element(cert, cursor, end, 0x30)
    if cert[cursor] == 0xa0:  # optional X.509 version
        _, _, cursor = asn1_element(cert, cursor, end, 0xa0)
    for tag in (0x02, 0x30, 0x30, 0x30):  # serial, algorithm, issuer, validity
        _, _, cursor = asn1_element(cert, cursor, end, tag)
    cursor, end, _ = asn1_element(cert, cursor, end, 0x30)  # subject
    ranges = {}
    while cursor < end:
        entry, entry_end, cursor = asn1_element(cert, cursor, end, 0x31)
        while entry < entry_end:
            attribute, attribute_end, entry = asn1_element(cert, entry, entry_end, 0x30)
            oid, oid_end, attribute = asn1_element(cert, attribute, attribute_end, 0x06)
            key = cert[oid:oid_end]
            expected = subject.get(key)
            if expected is None:
                if exact:
                    return []
                continue
            first, last, after = asn1_element(cert, attribute, attribute_end)
            if (cert[attribute] not in (0x0c, 0x13) or after != attribute_end or
                    cert[first:last] != expected or key in ranges):
                return []
            ranges[key] = (first, last)
    return list(ranges.values()) if len(ranges) == len(subject) else []


def approved_cms_subject_ranges(cms, leaf_sha256=DEVELOPER_ID_LEAF_SHA256,
                                subject=DEVELOPER_ID_PUBLIC_SUBJECT, *, exact=False, maximum_leaf_copies=1):
    try:
        cursor, end, after = asn1_element(cms, 0, len(cms), 0x30)
        if after != len(cms):
            return None
        start, oid_end, cursor = asn1_element(cms, cursor, end, 0x06)
        if cms[start:oid_end] != CMS_SIGNED_DATA_OID:
            return None
        start, wrapped_end, after = asn1_element(cms, cursor, end, 0xa0)
        if after != end:
            return None
        cursor, end, after = asn1_element(cms, start, wrapped_end, 0x30)
        if after != wrapped_end:
            return None
        for tag in (0x02, 0x31, 0x30):
            _, _, cursor = asn1_element(cms, cursor, end, tag)
        cursor, end, _ = asn1_element(cms, cursor, end, 0xa0)
        approved, leaves = [], 0
        while cursor < end:
            _, _, next_cert = asn1_element(cms, cursor, end, 0x30)
            cert = cms[cursor:next_cert]
            if hashlib.sha256(cert).hexdigest() == leaf_sha256:
                leaves += 1
                ranges = approved_leaf_subject_ranges(cert, subject, exact=exact)
                if leaves > maximum_leaf_copies or not ranges:
                    return []
                approved.extend((cursor + first, cursor + last) for first, last in ranges)
            cursor = next_cert
        return approved
    except ValueError:
        return None


def macho_signature_subject(stream, offset, length):
    stream.seek(offset)
    header = stream.read(32)
    if len(header) != 32 or header[:4] != MACH_O_64:
        return None
    count, size = struct.unpack_from('<II', header, 16)
    if not 0 < count <= 128 or not 0 < size <= min(1024**2, length - len(header)):
        return None
    commands = stream.read(size)
    if len(commands) != size:
        return None
    cursor, signature = 0, None
    for _ in range(count):
        if cursor + 8 > size:
            return None
        command, command_size = struct.unpack_from('<II', commands, cursor)
        if command_size < 8 or command_size % 8 or cursor + command_size > size:
            return None
        if command == LC_CODE_SIGNATURE:
            if signature is not None or command_size != 16:
                return None
            signature = struct.unpack_from('<II', commands, cursor + 8)
        cursor += command_size
    if cursor != size or signature is None:
        return None
    start, size = signature
    if start < len(header) + len(commands) or start + size != length or not 12 <= size <= MAX_CODE_SIGNATURE_BYTES:
        return None
    stream.seek(offset + start)
    blob = stream.read(size)
    if len(blob) != size:
        return None
    magic, used, count = struct.unpack_from('>III', blob)
    slots_end = 12 + count * 8
    if magic != CS_EMBEDDED_SIGNATURE or not 0 < count <= 64 or not slots_end <= used <= size:
        return None
    slots, identifiers, approved = [], set(), []
    for index in range(count):
        identifier, position = struct.unpack_from('>II', blob, 12 + index * 8)
        if identifier in identifiers or not slots_end <= position <= used - 8:
            return None
        identifiers.add(identifier)
        magic, item_size = struct.unpack_from('>II', blob, position)
        end = position + item_size
        if item_size < 8 or end > used or any(position < finish and first < end for first, finish in slots):
            return None
        slots.append((position, end))
        if identifier == CS_SIGNATURE_SLOT:
            if magic != CS_BLOB_WRAPPER:
                return None
            contents_start = offset + start + position + 8
            approved = [(contents_start + first, contents_start + last)
                        for first, last in approved_cms_subject_ranges(blob[position + 8:end]) or []]
    return approved


def signed_subject_ranges(stream, length, magic):
    if magic == MACH_O_64:
        return macho_signature_subject(stream, 0, length) or []
    arch_format = FAT_MACH_O[magic]
    arch_size = struct.calcsize(arch_format)
    stream.seek(4)
    count_bytes = stream.read(4)
    if len(count_bytes) != 4:
        return []
    count = struct.unpack('>I', count_bytes)[0]
    table_end = 8 + count * arch_size
    if not 0 < count <= 16 or table_end > length:
        return []
    table = stream.read(count * arch_size)
    slices = []
    for arch in struct.iter_unpack(arch_format, table):
        _, _, start, size, *_ = arch
        if start < table_end or not 0 < size <= length - start:
            return []
        if any(start < end and first < start + size for first, end in slices):
            return []
        slices.append((start, start + size))
    return [subject for start, end in slices
            for subject in macho_signature_subject(stream, start, end - start) or []]


WINDOWS_DESKTOP_AUTHENTICODE_SCRIPT = r'''$ErrorActionPreference='Stop'
# Temporary Azure Public Trust profile used during the Desktop publisher transition.
function Test-TemporaryArtifactPublisher($signature) {
  $leaf = $signature.SignerCertificate
  if (!$leaf -or !$signature.TimeStamperCertificate) { return $false }
  $extension = $leaf.Extensions['2.5.29.37']
  if (!$extension) { return $false }
  $usage = [System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($extension, $extension.Critical)
  $ekus = @($usage.EnhancedKeyUsages | ForEach-Object { $_.Value })
  if ($ekus -notcontains '1.3.6.1.4.1.311.97.1.0' -or
      $ekus -notcontains '1.3.6.1.4.1.311.97.671679781.663151708.525747025.49833456') { return $false }
  $chain = [System.Security.Cryptography.X509Certificates.X509Chain]::new()
  try {
    # Authenticode already validated the timestamp and signature. Use the leaf's
    # issuance time for this separate check of the issuing hierarchy.
    $chain.ChainPolicy.VerificationTime = $leaf.NotBefore.AddSeconds(1)
    $chain.ChainPolicy.RevocationMode = 'NoCheck'
    if (!$chain.Build($leaf)) { return $false }
    $root = $chain.ChainElements[$chain.ChainElements.Count - 1].Certificate
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
      return [BitConverter]::ToString($sha256.ComputeHash($root.RawData)).Replace('-', '') -ceq '5367F20C7ADE0E2BCA790915056D086B720C33C1FA2A2661ACF787E3292E1270'
    } finally { $sha256.Dispose() }
  } finally { $chain.Dispose() }
}
$p=[Console]::In.ReadToEnd()
$s=Get-AuthenticodeSignature -LiteralPath $p
if ($s.Status -ne 'Valid' -or $s.SignatureType -ne 'Authenticode' -or !$s.SignerCertificate) { exit 1 }
$temporary = Test-TemporaryArtifactPublisher $s
if (!$temporary -and $s.SignerCertificate.Subject -notmatch '(?:^|,\s*)CN="?Aglit AI(?:[,"]|$)') { exit 1 }
$sha256 = [System.Security.Cryptography.SHA256]::Create()
try {
  $fingerprint = [BitConverter]::ToString($sha256.ComputeHash($s.SignerCertificate.RawData)).Replace('-', '').ToLowerInvariant()
  [Console]::Out.Write((@{subject=$s.SignerCertificate.Subject;certificateThumbprint=$s.SignerCertificate.Thumbprint.ToUpperInvariant();temporary=$temporary;leafSha256=$fingerprint}|ConvertTo-Json -Compress))
} finally { $sha256.Dispose() }
'''


def windows_desktop_authenticode(file, *, required):
    powershell = pathlib.Path(os.environ.get('SystemRoot', r'C:\Windows'),
                              'System32/WindowsPowerShell/v1.0/powershell.exe')
    result = subprocess.run([str(powershell), '-NoLogo', '-NoProfile', '-NonInteractive',
                             '-Command', WINDOWS_DESKTOP_AUTHENTICODE_SCRIPT],
                            input=str(file).encode('utf8'), stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, timeout=120)
    need(result.returncode == 0 or not required, 'windows-publisher')
    if result.returncode != 0:
        return None
    proof = json.loads(result.stdout)
    need(type(proof) is dict and set(proof) == {'subject', 'certificateThumbprint', 'temporary', 'leafSha256'}
         and type(proof['temporary']) is bool and re.fullmatch('[a-f0-9]{64}', proof['leafSha256']),
         'windows-publisher')
    return proof


def pe_certificate_table(stream, length, *, require_well_formed=False):
    """Return the single terminal Authenticode certificate and changed header offsets."""
    stream.seek(0)
    dos = stream.read(64)
    if len(dos) != 64 or dos[:2] != b'MZ':
        return None
    offset = struct.unpack_from('<I', dos, 60)[0]
    if not 64 <= offset <= min(length - 24, 1024**2):
        return None
    stream.seek(offset)
    header = stream.read(24)
    if header[:4] != b'PE\0\0':
        return None
    optional_size = struct.unpack_from('<H', header, 20)[0]
    if not 136 <= optional_size <= 4096:
        return None
    optional = stream.read(optional_size)
    directory = {b'\x0b\x01': 96, b'\x0b\x02': 112}.get(optional[:2])
    if directory is None or len(optional) < directory + 40:
        return None
    if struct.unpack_from('<I', optional, directory - 4)[0] < 5:
        return None
    security = directory + 32
    start, size = struct.unpack_from('<II', optional, security)
    if not start and not size:
        return None
    if not (offset + 24 + optional_size <= start and start % 8 == 0 and start + size == length
            and 8 < size <= MAX_CODE_SIGNATURE_BYTES):
        need(not require_well_formed, 'windows-publisher')
        return None
    stream.seek(start)
    record = stream.read(size)
    if len(record) != size or struct.unpack_from('<IHH', record) != (size, 0x0200, 2):
        need(not require_well_formed, 'windows-publisher')
        return None
    try:
        _, _, end = asn1_element(record, 8, len(record), 0x30)
    except ValueError:
        need(not require_well_formed, 'windows-publisher')
        return None
    if len(record) - end > 7 or any(record[end:]):
        need(not require_well_formed, 'windows-publisher')
        return None
    return start, record, end, offset + 24 + 64, offset + 24 + security


def windows_public_subject_ranges(table, proof):
    if not proof or not proof['temporary']:
        return []
    start, record, end, _, _ = table
    # SignTool emits two byte-identical copies of the selected signing leaf.
    # Each copy must match the native fingerprint and the closed subject.
    ranges = approved_cms_subject_ranges(record[8:end], proof['leafSha256'],
                                         WINDOWS_DESKTOP_PUBLIC_SUBJECT, exact=True,
                                         maximum_leaf_copies=2) or []
    return [(start + 8 + first, start + 8 + last) for first, last in ranges]


def windows_image_digest(stream, end, header):
    digest = hashlib.sha256(header)
    stream.seek(len(header))
    while stream.tell() < end:
        amount = min(1024 * 1024, end - stream.tell())
        chunk = stream.read(amount)
        need(len(chunk) == amount, 'entry-size')
        digest.update(chunk)
    return digest


def windows_image_checksum(stream, end, header):
    # Authenticode overwrote the COFF optional-header checksum. Recompute the
    # original folded sum over little-endian words on the native Windows host.
    # Padding bytes are all zero and contribute only to the file length.
    stream.seek(0)
    total = 0
    while stream.tell() < end:
        first = stream.tell() == 0
        amount = min(2 * 1024 * 1024, end - stream.tell())
        chunk = stream.read(amount)
        need(len(chunk) == amount and amount % 2 == 0, 'entry-size')
        if first:
            chunk = header + chunk[len(header):]
        total += sum(memoryview(chunk).cast('H'))
    while total > 0xffff:
        total = (total & 0xffff) + (total >> 16)
    return total


def windows_unsigned_digests(stream, length, table):
    """Reconstruct the original PE with a zero or valid image checksum.

    Only the checksum, security directory and bounded zero alignment change.
    The caller must independently prove the original length and full digest
    from immutable source before any of the original bytes are classified.
    """
    start, _, _, checksum, security = table
    stream.seek(0)
    header = bytearray(stream.read(security + 8))
    need(len(header) == security + 8 and len(header) <= start <= length, 'entry-size')
    header[checksum:checksum + 4] = b'\0' * 4
    header[security:security + 8] = b'\0' * 8
    tail_size = min(7, start - len(header))
    common = start - tail_size
    digest = windows_image_digest(stream, common, header)
    tail = stream.read(tail_size)
    need(len(tail) == tail_size, 'entry-size')
    first = len(tail.rstrip(b'\0'))
    for used in range(tail_size, first - 1, -1):
        result = digest.copy()
        result.update(tail[:used])
        yield common + used, result.hexdigest()
    image_sum = windows_image_checksum(stream, start, header)
    for used in range(tail_size, first - 1, -1):
        size = common + used
        struct.pack_into('<I', header, checksum, image_sum + size)
        yield size, windows_image_digest(stream, size, header).hexdigest()


def proven_windows_copy(stream, length, prove_unsigned):
    if not WINDOWS_DESKTOP_SIGNED:
        return None
    table = pe_certificate_table(stream, length)
    if table is None:
        return None
    if any(prove_unsigned(size, digest) for size, digest in windows_unsigned_digests(stream, length, table)):
        return table
    return None


def scan_windows_desktop_pe(stream, length, public_prefix, public_ranges, *, require_signature=False):
    # The archive stream is not seekable. Verify and scan the same private
    # copy, and bind any redaction to the actual native signer's certificate.
    with tempfile.TemporaryDirectory(prefix='aglit-release-pe-') as temporary:
        file = pathlib.Path(temporary, 'member.exe')
        with file.open('xb') as held:
            copied = 0
            while chunk := stream.read(1024 * 1024):
                copied += len(chunk)
                need(copied <= length, 'entry-size')
                held.write(chunk)
            need(copied == length, 'entry-size')
        # WinVerifyTrust requires the writer to be closed even when flushed.
        with file.open('rb') as held:
            table = pe_certificate_table(held, length)
            if require_signature:
                need(table is not None and (not public_prefix or public_prefix == table[0]), 'windows-publisher')
                if public_prefix:
                    scan_windows_signing_header(held, table)
            ranges = []
            if table is not None and (require_signature or b'Allen Wang' in table[1]):
                proof = windows_desktop_authenticode(file, required=require_signature)
                ranges = windows_public_subject_ranges(table, proof)
            held.seek(0)
            return scan_checked_bytes(held, length, public_prefix, public_ranges, ranges)


def inspect_windows_electron_signature(stream, length, file):
    # The closed Electron replay proves the generated unsigned image. Admit
    # and scan every byte the signing transform adds or modifies separately.
    table = pe_certificate_table(stream, length, require_well_formed=True)
    if table is None:
        need(not WINDOWS_DESKTOP_SIGNED, 'windows-publisher')
        return
    need(WINDOWS_DESKTOP_SIGNED and file is not None, 'windows-publisher')
    proof = windows_desktop_authenticode(file, required=True)
    scan_windows_certificate(table, proof)
    scan_windows_signing_header(stream, table)


def scan_windows_signing_header(stream, table):
    for start, size in ((table[3], 4), (table[4], 8)):
        stream.seek(start)
        scan_checked_bytes(io.BytesIO(stream.read(size)), size)


def scan_windows_certificate(table, proof):
    start, record, _, _, _ = table
    ranges = [(first - start, last - start) for first, last in windows_public_subject_ranges(table, proof)]
    scan_checked_bytes(io.BytesIO(record), len(record), identity_ranges=ranges)


def scan_stream(stream, length, public_prefix=0, public_ranges=()):
    if public_prefix == length or not PRIVATE_LITERALS:
        return scan_checked_bytes(stream, length, public_prefix, public_ranges)
    if WINDOWS_DESKTOP_SIGNED:
        magic = stream.read(4)
        stream = PrefixedReader(magic, stream)
        if magic.startswith(b'MZ'):
            need(0 <= length <= MAX_FILE, 'inspection-budget')
            return scan_windows_desktop_pe(stream, length, public_prefix, public_ranges)
        return scan_checked_bytes(stream, length, public_prefix, public_ranges)
    if TARGET_PLATFORM != 'mac':
        return scan_checked_bytes(stream, length, public_prefix, public_ranges)
    magic = stream.read(4)
    if magic != MACH_O_64 and magic not in FAT_MACH_O:
        return scan_checked_bytes(PrefixedReader(magic, stream), length, public_prefix, public_ranges)
    # The member reader accounts for each original byte once. A bounded
    # temporary copy lets the signature parser seek without changing that
    # accounting or holding large native binaries in memory.
    need(0 <= length <= MAX_FILE, 'inspection-budget')
    with tempfile.TemporaryFile() as held:
        held.write(magic)
        copied = len(magic)
        while chunk := stream.read(1024 * 1024):
            copied += len(chunk)
            need(copied <= length, 'entry-size')
            held.write(chunk)
        need(copied == length, 'entry-size')
        identity_ranges = signed_subject_ranges(held, length, magic)
        held.seek(0)
        return scan_checked_bytes(held, length, public_prefix, public_ranges, identity_ranges)


privacy_pool = None


def init_privacy_worker(literals, rules):
    global PRIVATE_LITERALS, RULES
    PRIVATE_LITERALS, RULES = literals, rules


def check_window(window, identity_window):
    views = private_data_views(window)
    for index, view in enumerate(views):
        # Scan each distinct representation once.
        if any(view == previous for previous in views[:index]):
            continue
        reason = matches_private_data(view, check_private_identity=identity_window is None)
        need(reason is None, reason)
    if identity_window is not None:
        for view in private_data_views(bytes(identity_window)):
            reason = matches_private_data(view)
            need(reason is None, reason)


def remember_window(window_hash):
    if window_hash is not None and len(private_windows) < PRIVATE_WINDOW_LIMIT:
        private_windows.add(window_hash)


def finish_window(item):
    future, window_hash = item
    future.result()
    remember_window(window_hash)


def inspect_mac_zip_content(stream):
    global privacy_pool
    from concurrent.futures import ProcessPoolExecutor
    import multiprocessing

    workers = min(3, (os.cpu_count() or 1) - 1)
    if workers < 2:
        return inspect_zip(stream)
    with ProcessPoolExecutor(max_workers=workers, mp_context=multiprocessing.get_context('spawn'),
                             initializer=init_privacy_worker, initargs=(PRIVATE_LITERALS, RULES)) as pool:
        privacy_pool = pool
        try:
            return inspect_zip(stream)
        finally:
            privacy_pool = None


def scan_checked_bytes(stream, length, public_prefix=0, public_ranges=(), identity_ranges=()):
    global count, total
    count += 1
    need(count <= MAX_ENTRIES and 0 <= public_prefix <= length <= MAX_FILE, 'inspection-budget')
    total += length
    need(total <= MAX_TOTAL, 'inspection-budget')
    need(not public_prefix or not public_ranges, 'public-source-ranges')
    ranges, range_index = [], 0
    need(len(public_ranges) <= MAX_ENTRIES * 2, 'public-source-ranges')
    for begin, end in sorted(public_ranges):
        need(type(begin) is int and type(end) is int and 0 <= begin < end <= length,
             'public-source-ranges')
        if ranges and begin <= ranges[-1][1]:
            ranges[-1] = (ranges[-1][0], max(end, ranges[-1][1]))
        else:
            ranges.append((begin, end))
    digest = hashlib.sha256()
    pending = []
    carry = b''
    seen = 0
    while True:
        chunk = stream.read(1024 * 1024)
        if not chunk:
            break
        seen += len(chunk)
        need(seen <= length, 'entry-size')
        digest.update(chunk)
        if ranges:
            start = seen - len(chunk)
            while range_index < len(ranges) and ranges[range_index][1] <= start:
                range_index += 1
            at, replaced = range_index, None
            while at < len(ranges) and ranges[at][0] < seen:
                begin, end = max(start, ranges[at][0]) - start, min(seen, ranges[at][1]) - start
                if end > begin:
                    if replaced is None:
                        replaced = bytearray(chunk)
                    # Keep a separator in every representation; do not join
                    # unrelated unproved bytes by deleting a public span.
                    replaced[begin:end] = b' ' * (end - begin)
                at += 1
            if replaced is not None:
                chunk = bytes(replaced)
        if seen <= public_prefix:
            continue
        chunk = chunk[max(0, public_prefix - (seen - len(chunk))):]
        # Inspect ASCII/UTF-8 and UTF-16 representations. Preserve a bounded tail
        # so a token crossing read boundaries is still inspected.
        window = carry + chunk
        # Both containers still undergo independent structural and byte-level
        # checks. Reuse only a passing privacy verdict for the same transformed
        # window, including the carry that preserves cross-chunk matches.
        identity_window = None
        start = seen - len(window)
        for begin, end in identity_ranges:
            left, right = max(start, begin) - start, min(seen, end) - start
            if left < right:
                if identity_window is None:
                    identity_window = bytearray(window)
                identity_window[left:right] = b' ' * (right - left)
        window_hash = hashlib.sha256(window).digest() if identity_window is None and TARGET_PLATFORM in ('mac', 'win') and len(window) >= 65536 else None
        if window_hash is None or window_hash not in private_windows:
            if privacy_pool is not None and length >= 2 * 1024 * 1024:
                # Only the independent privacy checks run out of process. Keep
                # hashing, masking, carry and all archive budgets in the reader.
                pending.append((privacy_pool.submit(check_window, window, identity_window), window_hash))
                if len(pending) >= 6:
                    finish_window(pending.pop(0))
            else:
                check_window(window, identity_window)
                remember_window(window_hash)
        carry = window[-4096:]
    # Surface worker errors in the original member's rejection context.
    for item in pending:
        finish_window(item)
    need(seen == length, 'entry-size')
    return digest.hexdigest()

class PrefixedReader:
    def __init__(self, prefix, stream):
        self.prefix, self.stream = prefix, stream

    def read(self, size=-1):
        if size < 0:
            prefix, self.prefix = self.prefix, b''
            return prefix + self.stream.read()
        prefix, self.prefix = self.prefix[:size], self.prefix[size:]
        return prefix + self.stream.read(size - len(prefix)) if len(prefix) < size else prefix


def tar_header(prefix):
    if len(prefix) != 512:
        return False
    try:
        # Includes checksum/numeric validation for V7 headers without ustar.
        # This parses one bounded header and never opens/extracts its member.
        tarfile.TarInfo.frombuf(prefix, 'utf-8', 'surrogateescape')
        return True
    except (tarfile.HeaderError, ValueError, OverflowError):
        return False


def asar_header(prefix, length):
    if len(prefix) < 16:
        return False
    size_length, header_size, payload_size, json_size = struct.unpack('<IIII', prefix[:16])
    aligned = (json_size + 3) // 4 * 4
    # Same Pickle framing as read_inventory; no JSON or claimed paths are trusted.
    return (size_length == 4 and 8 <= header_size <= 32 * 1024**2 and
            payload_size == 4 + aligned and header_size == 4 + payload_size and
            0 < json_size <= header_size - 8 and 8 + header_size <= length <= MAX_FILE)


def archive_kind(name, prefix, length):
    lower = name.lower()
    if lower.endswith('.asar'):
        kind = 'asar'
    elif lower.endswith('.zip'):
        kind = 'zip'
    elif lower.endswith(('.tar', '.tar.gz', '.tgz', '.tar.bz2', '.tar.xz')):
        kind = 'tar'
    else:
        kind = None
        # These formats have no recursive privacy admission. Brotli/LZMA and
        # disk images do not all have a reliable bounded leading signature.
        need(not lower.endswith(('.7z', '.rar', '.dmg', '.iso', '.vhdx', '.img', '.qcow2',
                                 '.tvm', '.gz', '.gzip', '.bz', '.bz2', '.bzip2', '.xz',
                                 '.zst', '.zstd', '.br', '.lzma', '.lz4', '.z',
                                 '.zlib', '.deflate')),
             'unsupported-embedded-archive')
    # RFC1950: DEFLATE method, supported window size and complete FCHECK header.
    zlib_header = (len(prefix) >= 2 and (prefix[0] & 0x0f) == 8 and prefix[0] >> 4 <= 7 and
                   int.from_bytes(prefix[:2], 'big') % 31 == 0)
    detected = None
    if prefix.startswith((b'PK\x03\x04', b'PK\x05\x06', b'PK\x07\x08')):
        detected = 'zip'
    elif prefix.startswith(b'\x1f\x8b'):
        detected = 'gzip'
    elif len(prefix) >= 4 and prefix[:3] == b'BZh' and prefix[3:4] in b'123456789':
        detected = 'bzip2'
    elif prefix.startswith(b'\xfd7zXZ\x00'):
        detected = 'xz'
    elif asar_header(prefix, length):
        detected = 'asar'
    elif tar_header(prefix):
        detected = 'tar'
    elif (prefix.startswith((b'7z\xbc\xaf\x27\x1c', b'Rar!\x1a\x07', b'\x28\xb5\x2f\xfd',
                             b'\x04\x22\x4d\x18', b'\x02\x21\x4c\x18', b'\x1f\x9d',
                             b'vhdxfile', b'QFI\xfb')) or
          len(prefix) >= 4 and 0x50 <= prefix[0] <= 0x5f and prefix[1:4] == b'\x2a\x4d\x18' or
          zlib_header):
        raise Rejected('unsupported-embedded-archive')
    # Never scan a recognized compressed container as opaque raw bytes, even
    # when it has been renamed. Only existing recursive formats may proceed.
    compression = next((value for suffixes, value in (
        (('.tar.gz', '.tgz'), 'gzip'), (('.tar.bz2',), 'bzip2'), (('.tar.xz',), 'xz'))
        if lower.endswith(suffixes)), None)
    if compression is not None:
        need(detected == compression, 'archive-format')
    elif detected is not None:
        need(detected == kind and kind in ('zip', 'tar', 'asar'), 'archive-format')
    if kind in ('zip', 'asar'):
        need(detected == kind, 'archive-format')
    return kind

def cli_public_contact_ranges(member, body):
    # Shared with the CLI tarball scanner. Only the public mailbox in its
    # exact publisher check or licensing notice is excluded from byte matching.
    if member == 'src/updates.cjs':
        publisher = b'developers@aglit.ai'
        plain = (b"need(value.name === name && value._npmUser?.name === 'aglit-ai-dev' && "
                 b"value._npmUser?.email === 'developers@aglit.ai' &&")
        minified = (b"need(value.name===name&&value._npmUser?.name==='aglit-ai-dev'&&"
                    b"value._npmUser?.email==='developers@aglit.ai'&&")
        need(body.count(plain) + body.count(minified) == 1 and body.count(publisher) == 1,
             'npm-public-publisher-source')
        start = body.index(publisher)
        return [(start, start + len(publisher))]
    notice = b'For licensing, contact sales@aglit.ai.'
    if member == 'LICENSE' and body.count(notice) == 1:
        start = body.index(notice) + len(b'For licensing, contact ')
        return [(start, start + len(b'sales@aglit.ai'))]
    return []


def inspect_windows_cli_archive(body):
    # The bootstrap writer emits a deterministic, sorted, single-disk ZIP.
    # Regenerating it from the proved contents also checks deflate padding,
    # hidden/archive metadata, and any trailing or unreferenced bytes.
    reason = 'windows-cli-bootstrap-proof-unavailable'
    owned, seen, expanded = set(), set(), 0
    rebuilt = io.BytesIO()
    need(NPM_PROVENANCE is not None, reason)
    with zipfile.ZipFile(io.BytesIO(body)) as archive, zipfile.ZipFile(
            rebuilt, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as canonical:
        rows = archive.infolist()
        need(0 < len(rows) <= 15000 and [entry.filename for entry in rows] ==
             sorted(entry.filename for entry in rows), reason)
        for entry in rows:
            name = entry.filename
            shared_zip.windows_path(name)
            need(not entry.is_dir() and name.casefold() not in seen and
                 entry.external_attr >> 16 in (0o100666, 0o100777) and
                 0 <= entry.file_size <= 16 * 1024**2, reason)
            seen.add(name.casefold())
            expanded += entry.file_size
            need(expanded <= 128 * 1024**2, reason)
            payload = archive.read(entry)
            need(len(payload) == entry.file_size, reason)
            if name.startswith('node_modules/npm/'):
                package, relative = 'npm', name.removeprefix('node_modules/npm/')
            elif name.startswith('mini-computer-cli/node_modules/'):
                member = public_npm.package_member(name)
                parents = name.removeprefix('mini-computer-cli/node_modules/').split('/node_modules/')[:-1]
                need(member is not None and member[0] != 'npm' and
                     all(parent != 'npm' and parent in WINDOWS_CLI_VENDOR_PINS for parent in parents), reason)
                package, relative = member
            else:
                relative = name.removeprefix('mini-computer-cli/')
                need(relative != name and relative in WINDOWS_CLI_MEMBERS and
                     0 < len(payload) <= 1024**2, reason)
                public_path(name)
                text = payload.decode('utf8', 'strict')
                need(not any(ord(c) < 32 and c not in '\n\r\t' for c in text), reason)
                scan_stream(io.BytesIO(payload), len(payload),
                            public_ranges=cli_public_contact_ranges(relative, payload))
                owned.add(relative)
                package = None
            if package is not None:
                pin = WINDOWS_CLI_VENDOR_PINS.get(package)
                need(pin is not None and NPM_PROVENANCE.prove_locked_member(
                    package, pin['version'], pin['integrity'], relative, len(payload),
                    hashlib.sha256(payload).hexdigest()), reason)
            record = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            record.create_system = 3
            record.external_attr = entry.external_attr & 0xffff0000
            record.compress_type = zipfile.ZIP_DEFLATED
            canonical.writestr(record, payload)
    need(owned == WINDOWS_CLI_MEMBERS and rebuilt.getbuffer() == body, reason)


def inspect_windows_desktop_archive(name, stream, length):
    reason = 'windows-desktop-archive-proof-unavailable'
    need(0 < length <= 64 * 1024**2, reason)
    body = stream.read(length + 1)
    need(len(body) == length, 'entry-size')
    digest = hashlib.sha256(body).hexdigest()
    if name == WINDOWS_OPENSSH_ARCHIVE:
        need(digest == WINDOWS_OPENSSH_ARCHIVE_SHA, reason)
    elif digest not in WINDOWS_VERIFIED_CLI_ARCHIVES:
        try:
            inspect_windows_cli_archive(body)
        except public_npm.ProofUnavailable:
            raise Rejected('public-npm-proof-unavailable') from None
        except (OSError, ValueError, RuntimeError, zipfile.BadZipFile):
            raise Rejected('windows-cli-bootstrap-proof-unavailable') from None
        WINDOWS_VERIFIED_CLI_ARCHIVES.add(digest)
    return scan_stream(io.BytesIO(body), length, public_prefix=length)


def inspect_entry(name, stream, length, depth, asar_context=None):
    try:
        return _inspect_entry(name, stream, length, depth, asar_context)
    except Rejected as error:
        annotate_member_rejection(error, name, length)
        raise


def _inspect_entry(name, stream, length, depth, asar_context=None):
    public_path(name)
    if WINDOWS_DESKTOP_SIGNED and WINDOWS_OPENSSH_ARCHIVE_SHA is not None and depth == 0:
        if name in (WINDOWS_CLI_ARCHIVE, WINDOWS_OPENSSH_ARCHIVE):
            return inspect_windows_desktop_archive(name, stream, length)
        expected = WINDOWS_VM_PUBLIC_FILES.get(name)
        if name == WINDOWS_VM_TRANSPORT_NODE:
            # Both roles carry the same original Node.js distribution bytes.
            original = public_vendor.records('win')[WINDOWS_PACKAGED_NODE]
            expected = original['originalBytes'], original['originalSha256']
        if expected is not None:
            reason = 'windows-desktop-vm-resource-proof-unavailable'
            need(length == expected[0], reason)
            digest = scan_stream(stream, length, public_prefix=length)
            need(digest == expected[1], reason)
            return digest
    if name in ('dist/models/aglit-original.vrm', 'dist/models/lucas-transparent-v2.png') and TECHNICAL_LITERAL_PROVENANCE is not None:
        need(0 < length <= 32 * 1024**2, 'source-vrm-proof')
        body = stream.read(length + 1)
        need(len(body) == length, 'entry-size')
        try:
            ranges = TECHNICAL_LITERAL_PROVENANCE.vrm_ranges(name, body)
        except Exception:
            raise Rejected('source-vrm-proof') from None
        if ranges:
            digest = scan_stream(io.BytesIO(body), length, public_ranges=ranges)
            PUBLIC_BYTE_RANGES[(name, length, digest)] = ranges
            return digest
        stream = io.BytesIO(body)
    helper = (asar_context or {}).get('codex_computer_use', {}).get(name)
    if helper is not None:
        need(length == helper[0], 'public-codex-computer-use-proof-unavailable')
        digest = scan_stream(stream, length, length)
        need(digest == helper[1], 'public-codex-computer-use-proof-unavailable')
        PUBLIC_BYTE_PREFIXES[(name, length, digest)] = length
        return digest
    tray_digest, tray_fallback = inspect_tray_entry(name, stream, length)
    if tray_digest is not None:
        return tray_digest
    if tray_fallback is not None:
        stream = io.BytesIO(tray_fallback)
    icon_digest = inspect_icon_entry(name, stream, length)
    if icon_digest is not None:
        return icon_digest
    if TARGET_PLATFORM == 'win' and asar_context is not None and name == 'Aglit AI.exe':
        return asar_context['windows_electron'].capture(stream, length)
    codex_macos_digest = inspect_codex_macos_entry(name, stream, length)
    if codex_macos_digest is not None:
        return codex_macos_digest
    portable_git_digest = inspect_portable_git_entry(name, stream, length)
    if portable_git_digest is not None:
        return portable_git_digest

    component_digest = inspect_dotnet_entry(name, stream, length)
    if component_digest is not None:
        return component_digest
    if TARGET_PLATFORM == 'mac' and name.startswith('__MACOSX/') and posixpath.basename(name).startswith('._'):
        # A ditto sidecar such as ._app.asar is AppleDouble metadata, not ASAR.
        # Validate its native shape and scan every byte; no vendor exemption.
        prefix = stream.read(50)
        need(len(prefix) == 50 and struct.unpack('>II', prefix[:8]) == (0x51607, 0x20000) and
             struct.unpack('>H', prefix[24:26])[0] == 2, 'appledouble-metadata')
        finder, resource = struct.unpack('>III', prefix[26:38]), struct.unpack('>III', prefix[38:50])
        need(finder == (9, 50, length - 50) and resource == (2, length, 0) and
             50 <= length <= 16 * 1024**2, 'appledouble-metadata')
        with tempfile.TemporaryFile() as saved:
            saved.write(prefix)
            copied = len(prefix)
            while chunk := stream.read(1024 * 1024):
                copied += len(chunk)
                need(copied <= length, 'entry-size')
                saved.write(chunk)
            need(copied == length, 'entry-size')
            saved.seek(0)
            return scan_stream(saved, length)
    if oauth_proxy().applies(name, TARGET_PLATFORM):
        return inspect_oauth_proxy_entry(name, stream, length)
    if public_vendor.applies(name, TARGET_PLATFORM):
        need(count < MAX_ENTRIES and 0 < length <= MAX_FILE and total + length <= MAX_TOTAL, 'inspection-budget')
        with tempfile.TemporaryFile() as saved:
            copied, digest = 0, hashlib.sha256()
            while True:
                chunk = stream.read(1024 * 1024)
                if not chunk:
                    break
                copied += len(chunk)
                need(copied <= length, 'entry-size')
                saved.write(chunk)
                digest.update(chunk)
            need(copied == length, 'entry-size')
            try:
                prefix = public_vendor.admitted_prefix(name, saved, length, digest.hexdigest(), TARGET_PLATFORM)
            except public_vendor.VendorChanged as error:
                if WINDOWS_DESKTOP_SIGNED and not public_name_reason(name):
                    row = public_vendor.records(TARGET_PLATFORM)[name]
                    table = proven_windows_copy(saved, length, lambda size, sha:
                        (size, sha) == (row['originalBytes'], row['originalSha256']))
                    if table is not None:
                        saved.seek(0)
                        result = scan_windows_desktop_pe(saved, length, table[0], (), require_signature=True)
                        need(result == digest.hexdigest(), 'entry-size')
                        return result
                reason = str(error)
                raise Rejected(reason if reason in ('public-vendor-content-changed', 'public-vendor-proof-unavailable') else 'public-vendor-content-changed')
            saved.seek(0)
            result = scan_stream(saved, length, prefix)
            if public_name_reason(name):
                require_exact_public_file(name, length, result, public_name_reason(name))
            PUBLIC_BYTE_PREFIXES[(name, length, result)] = max(prefix,
                PUBLIC_BYTE_PREFIXES.get((name, length, result), 0))
            return result
    prefix = b''
    while len(prefix) < min(length, 512):
        chunk = stream.read(min(length, 512) - len(prefix))
        need(chunk, 'entry-size')
        prefix += chunk
    stream = PrefixedReader(prefix, stream)
    try:
        kind = archive_kind(name, prefix, length)
        # Generic nested archives do not prove complete compressed-byte or tar
        # metadata coverage. Keep them private unless exact immutable upstream
        # bytes are independently proved below. Closed ASAR coverage is separate.
        need(kind not in ('zip', 'tar'), 'unsupported-embedded-archive')
    except Rejected as error:
        # Existing public npm authority proves the complete immutable member;
        # neither a package name nor a clean scan of compressed bytes suffices.
        if (str(error) in ('archive-format', 'unsupported-embedded-archive') and
                NPM_PROVENANCE is not None and public_npm.package_member(name) is not None):
            return inspect_npm_entry(name, stream, length, force_public=True)
        raise
    # wireguard-go b3bc704ef0ee, device/noise-protocol.go WGIdentifier.
    # Go concatenates this fixed protocol string with unrelated log text.
    # Prove its exact bytes and separate only its public @ from the scan.
    if kind is None and (TARGET_PLATFORM, name) in {
        ('mac', 'Aglit AI.app/Contents/Resources/wireguard/aglit-wireguard'),
        ('win', 'resources/wireguard/aglit-wireguard.exe'),
    } and 0 < length <= 32 * 1024**2:
        body = stream.read(length + 1)
        need(len(body) == length, 'entry-size')
        start = body.find(b'WireGuard v1 zx2c4 ')
        if start >= 0 and hashlib.sha256(body[start:start + 34]).hexdigest() == (
                'a5cb273fc875a17a0d550b24cc3b605dbc71788b7a0fcab918a495ccb74c373f'):
            return scan_stream(io.BytesIO(body), length, public_ranges=[(start + 24, start + 25)])
        stream = io.BytesIO(body)
    bootstrap = 'Aglit AI.app/Contents/Resources/customer-cli-bootstrap/mini-computer-cli/'
    if TARGET_PLATFORM == 'mac' and name in (bootstrap + 'LICENSE', bootstrap + 'src/updates.cjs'):
        need(kind is None and 0 < length <= 1024**2, 'cli-bootstrap-member')
        body = stream.read(length + 1)
        need(len(body) == length, 'entry-size')
        ranges = cli_public_contact_ranges(name.removeprefix(bootstrap), body)
        return scan_stream(io.BytesIO(body), length, public_ranges=ranges)
    # Partial literal proofs do not authorize an opaque/renamed container. The
    # held prefix was replayed, so owned scanning still sees every original byte.
    owned_digest = inspect_owned_entry(name, stream, length)
    if owned_digest is not None:
        return owned_digest
    if kind:
        need(depth < 5, 'archive-depth')
        with tempfile.TemporaryFile() as saved:
            copied = 0
            while True:
                data = stream.read(1024 * 1024)
                if not data:
                    break
                copied += len(data)
                need(copied <= length <= MAX_FILE, 'archive-size')
                saved.write(data)
            need(copied == length, 'archive-size')
            saved.seek(0)
            need(kind == 'asar', 'unsupported-embedded-archive')
            spans = inspect_asar(saved, length, depth + 1, name, asar_context)
            saved.seek(0)
            digest = scan_stream(saved, length, public_ranges=spans)
            if TARGET_PLATFORM == 'win' and asar_context is not None:
                asar_context['windows_electron'].observe_asar(name, saved, length, digest)
            if public_name_reason(name):
                require_exact_public_file(name, length, digest, public_name_reason(name))
            return digest
    if NPM_PROVENANCE is not None and (public_npm.package_member(name) is not None or
            TARGET_PLATFORM == 'mac' and NPM_PROVENANCE.mac_native_member(name) is not None):
        return inspect_npm_entry(name, stream, length, force_public=bool(public_name_reason(name)))
    return scan_stream(stream, length)

def inspect_asar(stream, length, depth, name=None, context=None):
    base, nodes, header_sha256 = asar_closed.read_inventory(stream, length, need, member_name, public_path, MAX_FILE, MAX_ENTRIES)
    if NATIVE_ELICITATION_CONTRACT is not None:
        NATIVE_ELICITATION_CONTRACT.observe_archive(name, nodes, depth)
    if any(node['kind'] == 'unpacked' or node['kind'] == 'link' and node['unpacked'] for node in nodes.values()):
        need(name is not None and context is not None, 'asar-unpacked-inventory-required')
        context['archives'].append((name, nodes, header_sha256))
    spans, packed = [], {}
    for member, node in nodes.items():
        if node['kind'] == 'link':
            need(not public_name_reason(member) and not public_name_reason(node['target']),
                 'private-resource-path')
        if node['kind'] != 'packed':
            continue
        size = node['size']
        stream.seek(base + node['offset'])
        # Keep every logical member's existing privacy/provenance scan, even
        # when the pinned ASAR writer deduplicates two exact payload ranges.
        with tempfile.TemporaryFile() as part:
            reader = asar_closed.MemberReader(stream, size, need)
            remaining = size
            while remaining:
                data = reader.read(min(1024 * 1024, remaining))
                need(data, 'asar-entry')
                part.write(data)
                remaining -= len(data)
            asar_closed.match_integrity(node['integrity'], reader.observation(), need)
            part.seek(0)
            if (NATIVE_ELICITATION_CONTRACT is not None and NATIVE_ELICITATION_CONTRACT.enabled
                    and name == NATIVE_ELICITATION_CONTRACT.asar and depth == 1 and member == 'package.json'):
                global DESKTOP_PACKAGE_METADATA_OBSERVATIONS
                need(size <= 65536, 'desktop-environment-package-binding')
                metadata = json.loads(part.read(size))
                actual = metadata.get('aglitDesktopEnvironment')
                need(type(metadata) is dict and (actual == DESKTOP_ENVIRONMENT if DESKTOP_ENVIRONMENT else
                     'aglitDesktopEnvironment' not in metadata), 'desktop-environment-package-binding')
                DESKTOP_PACKAGE_METADATA_OBSERVATIONS += 1
                part.seek(0)
            digest = inspect_entry(member, part, size, depth)
            packed[member] = {'kind': 'file', 'size': size, 'sha256': digest}
            if NATIVE_ELICITATION_CONTRACT is not None:
                NATIVE_ELICITATION_CONTRACT.observe(name, member, part, size, depth)
            public_bytes = PUBLIC_BYTE_PREFIXES.get((member, size, digest), 0)
            if public_bytes:
                spans.append((base + node['offset'], base + node['offset'] + public_bytes))
            spans.extend((base + node['offset'] + begin, base + node['offset'] + end)
                         for begin, end in PUBLIC_BYTE_RANGES.get((member, size, digest), ()))
    # Closed metadata permits only validated paths and integrity/offset scalars.
    # A filename token may project only after its exact public source path proves;
    # all corresponding packed/physical bytes must independently prove below.
    stream.seek(12)
    json_size = struct.unpack('<I', stream.read(4))[0]
    header = stream.read(json_size)
    need(hashlib.sha256(header).hexdigest() == header_sha256, 'asar-header-changed')
    public_leaves = {member.rsplit('/', 1)[-1] for member in nodes if public_name_reason(member)}
    token = rb'"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"'
    for match in re.finditer(token, header):
        value = json.loads(match.group())
        if value in public_leaves:
            spans.append((16 + match.start(), 16 + match.end()))
    if context is not None:
        context.setdefault('public_asar_paths', []).append((name, nodes, packed))
    else:
        verify_public_directories({**{key: {'kind': 'directory'} for key, node in nodes.items()
                                     if node['kind'] == 'directory'}, **packed})
    return spans


def exact_public_file(name, entry):
    return entry['kind'] == 'file' and PUBLIC_BYTE_PREFIXES.get(
        (name, entry['size'], entry['sha256']), -1) == entry['size']


def verify_public_directories(physical):
    for name, entry in physical.items():
        if entry['kind'] != 'directory' or not public_name_reason(name):
            continue
        need(any(row['kind'] == 'directory' for row in public_name_sources(name)), 'private-resource-path')
        need(any(child.startswith(name.rstrip('/') + '/') and exact_public_file(child, value)
                 for child, value in physical.items()), 'private-resource-path')


def verify_public_asar_paths(context):
    for archive, nodes, packed in context.get('public_asar_paths', []):
        public_files = dict(packed)
        for name, node in nodes.items():
            if node['kind'] == 'directory':
                public_files[name] = {'kind': 'directory'}
            elif node['kind'] == 'unpacked' and public_name_reason(name):
                physical_name = archive + '.unpacked/' + name
                actual = context['physical'].get(physical_name)
                need(actual is not None and exact_public_file(physical_name, actual), 'private-resource-path')
                public_files[name] = actual
                PUBLIC_BYTE_PREFIXES[(name, actual['size'], actual['sha256'])] = actual['size']
        verify_public_directories(public_files)


def verify_tray_inventory(inventory):
    if TARGET_PLATFORM != 'mac':
        return
    module = tray_resource()
    for seal_name, resource_name in zip(module.SEAL_NAMES, module.RESOURCE_NAMES):
        sealed = inventory.get(seal_name)
        if sealed and sealed[0] == 'file' and any(
                name == seal_name and digest == sealed[1]
                for name, _length, digest in PUBLIC_BYTE_RANGES):
            expected = hashlib.sha256(module.source(SOURCE_COMMIT, TRAY_SOURCE_BLOB)).hexdigest()
            need(inventory.get(resource_name) == ['file', expected], 'public-tray-resource-proof')


def inspection_context():
    global WINDOWS_ELECTRON_MODULE
    windows = None
    if TARGET_PLATFORM == 'win':
        if WINDOWS_ELECTRON_MODULE is None:
            spec = importlib.util.spec_from_file_location('owned_windows_electron', pathlib.Path(__file__).with_name('windows_electron_inspection.py'))
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            WINDOWS_ELECTRON_MODULE = module
        windows = WINDOWS_ELECTRON_MODULE.Container(globals())
    return {'archives': [], 'physical': {}, 'windows_electron': windows}


def inspect_zip_metadata(body):
    # Metadata is already bounded by the closed envelope's separate budgets.
    # It is not another logical file and acquires no public-content exception.
    for view in private_data_views(body):
        reason = matches_private_data(view)
        need(reason is None, reason)


def inspect_zip(stream, depth=0):
    public_zip_envelope.inspect(stream, need, inspect_zip_metadata,
                               max_file=MAX_FILE, max_entries=MAX_ENTRIES, max_total=MAX_TOTAL)
    inventory = {}
    context = inspection_context()
    try:
        seen = set()
        with release_zip(stream) as archive:
            entries = archive.infolist()
            if TARGET_PLATFORM == 'mac':
                try:
                    context['codex_computer_use'] = public_cua.zip_files(archive, CODEX_COMPUTER_USE_PIN)
                except Exception:
                    raise Rejected('public-codex-computer-use-proof-unavailable') from None
            need(0 < len(entries) <= MAX_ENTRIES, 'zip-inventory')
            for entry in entries:
                name = member_name(entry.filename, seen)
                need(name not in inventory and not entry.flag_bits & 1, 'zip-inventory')
                if entry.is_dir():
                    context['physical'][name.rstrip('/')] = {'kind': 'directory'}
                    continue
                mode = entry.external_attr >> 16
                with archive.open(entry) as data:
                    if stat.S_ISLNK(mode):
                        need(not public_name_reason(name), 'private-resource-path')
                        need(entry.file_size <= 2048, 'zip-link')
                        target = data.read().decode('utf8')
                        resolved = posixpath.normpath(posixpath.join(posixpath.dirname(name), target))
                        need(not target.startswith('/') and not resolved.startswith('../') and '\\' not in target, 'zip-link')
                        public_path(resolved)
                        scan_stream(io.BytesIO(target.encode()), len(target.encode()))
                        inventory[name] = ['link', target]
                        context['physical'][name] = {'kind': 'link', 'target': target}
                    else:
                        reader = asar_closed.MemberReader(data, entry.file_size, need)
                        if NATIVE_ELICITATION_CONTRACT is not None:
                            reader = NATIVE_ELICITATION_CONTRACT.physical_reader(name, reader, entry.file_size, depth)
                        inventory[name] = ['file', inspect_entry(name, reader, entry.file_size, depth, context)]
                        context['physical'][name] = reader.observation()
        ASAR_METADATA_OBSERVATIONS.extend(asar_closed.verify_unpacked(context['archives'], context['physical'], need))
        verify_public_asar_paths(context)
        verify_public_directories(context['physical'])
        verify_tray_inventory(inventory)
        if context['windows_electron'] is not None:
            context['windows_electron'].verify()
        return inventory
    finally:
        if context['windows_electron'] is not None:
            context['windows_electron'].close()


def directory_inventory(root, prefix=''):
    inventory = {}
    context = inspection_context()
    if TARGET_PLATFORM == 'mac':
        try:
            context['codex_computer_use'] = public_cua.directory_files(root, prefix, CODEX_COMPUTER_USE_PIN)
        except Exception:
            raise Rejected('public-codex-computer-use-proof-unavailable') from None
    try:
        seen = set()
        def unreadable(_error):
            raise Rejected('unreadable-native-resource')
        for current, directories, files in os.walk(root, followlinks=False, onerror=unreadable):
            for leaf in sorted(directories + files):
                file = pathlib.Path(current, leaf)
                name = member_name(canonical_release_name(prefix + file.relative_to(root).as_posix()), seen)
                if file.is_symlink():
                    need(not public_name_reason(name), 'private-resource-path')
                    target = os.readlink(file)
                    need(not os.path.isabs(target) and file.resolve().is_relative_to(root.resolve()), 'native-link')
                    scan_stream(io.BytesIO(target.encode()), len(target.encode()))
                    inventory[name] = ['link', target]
                    context['physical'][name] = {'kind': 'link', 'target': target}
                elif file.is_file():
                    before = file.lstat()
                    need(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and
                         file.resolve().is_relative_to(root.resolve()), 'asar-native-member')
                    descriptor = os.open(file, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_BINARY', 0))
                    with os.fdopen(descriptor, 'rb') as data:
                        held = os.fstat(data.fileno())
                        identity = lambda value: (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns, value.st_nlink)
                        stamp = lambda value: (*identity(value), value.st_ctime_ns, value.st_mode)
                        need(stat.S_ISREG(held.st_mode) and identity(before) == identity(held), 'asar-native-member')
                        reader = asar_closed.MemberReader(data, held.st_size, need)
                        if NATIVE_ELICITATION_CONTRACT is not None:
                            reader = NATIVE_ELICITATION_CONTRACT.physical_reader(name, reader, held.st_size, 0)
                        inventory[name] = ['file', inspect_entry(name, reader, held.st_size, 0, context)]
                        context['physical'][name] = reader.observation()
                        # Windows3.14 exposes different ctime/mode projections for
                        # lstat and fstat; each API's full observation must stay exact.
                        need(stamp(before) == stamp(file.lstat()) and stamp(held) == stamp(os.fstat(data.fileno())), 'asar-native-member-changed')
                else:
                    need(file.is_dir(), 'native-special-file')
                    context['physical'][name] = {'kind': 'directory'}
        ASAR_METADATA_OBSERVATIONS.extend(asar_closed.verify_unpacked(context['archives'], context['physical'], need))
        verify_public_asar_paths(context)
        verify_public_directories(context['physical'])
        verify_tray_inventory(inventory)
        if context['windows_electron'] is not None:
            context['windows_electron'].verify()
        return inventory
    finally:
        if context['windows_electron'] is not None:
            context['windows_electron'].close()


def measure_mac_inspection(stage, operation, *args):
    if TARGET_PLATFORM != 'mac' or os.environ.get('AGLIT_MAC_INSPECTION_TIMING_FD') != '3':
        return operation(*args)
    started_at_ms = time.time_ns() // 1_000_000
    started = time.monotonic_ns()
    success = False
    try:
        result = operation(*args)
        success = True
        return result
    finally:
        row = {'phase': 'mac-native-inspection', 'stage': stage, 'startedAtMs': started_at_ms,
               'elapsedMs': (time.monotonic_ns() - started) // 1_000_000, 'success': success}
        try:
            os.write(3, (json.dumps(row, separators=(',', ':')) + '\n').encode())
        except OSError:
            # Timing availability cannot change the signed inspection decision.
            pass


def inspect_mac_zip(archive):
    # Desktop ships only the ZIP the CLI installs: verify the app's Developer ID signature.
    need(sys.platform == 'darwin', 'native-mac-inspection-required')
    requirement = '=anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8" and certificate leaf[subject.CN] = "Developer ID Application: Allen Wang (JXF6MR68Q8)"'
    with tempfile.TemporaryDirectory(prefix='aglit-release-app-') as temporary:
        measure_mac_inspection('zip-extract', run, ['/usr/bin/ditto', '-x', '-k', str(archive), temporary], 600)
        application = pathlib.Path(temporary, application_name())
        need(application.is_dir() and not application.is_symlink(), 'zip-application')
        measure_mac_inspection('zipped-app-signature', run, ['/usr/bin/codesign', '--verify', '--deep', '--strict', '-R', requirement + (' and identifier \"' + DESKTOP_ENVIRONMENT['appId'] + '\"' if DESKTOP_ENVIRONMENT else ''), str(application)])

def inspect_mac(installer, zipped, package):
    need(sys.platform == 'darwin', 'native-mac-inspection-required')
    publisher = ('JXF6MR68Q8', 'Allen Wang') if package == 'desktop-app' else ('8DVJD3J343', 'Aglit AI, Inc.')
    team, name = publisher
    requirement = f'=anchor apple generic and certificate leaf[subject.OU] = "{team}" and certificate leaf[subject.CN] = "Developer ID Application: {name} ({team})"'
    measure_mac_inspection('dmg-signature', run, ['/usr/bin/codesign', '--verify', '--strict', '-R', requirement, str(installer)])
    run(['/usr/bin/xcrun', 'stapler', 'validate', str(installer)])
    run(['/usr/sbin/spctl', '--assess', '--type', 'open', '--context', 'context:primary-signature', str(installer)])
    with tempfile.TemporaryDirectory(prefix='aglit-release-mount-') as temporary:
        mount = pathlib.Path(temporary, 'volume')
        mount.mkdir()
        mounted = False
        try:
            measure_mac_inspection('dmg-mount', run, ['/usr/bin/hdiutil', 'attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', str(mount), str(installer)])
            mounted = True
            need(set(p.name for p in mount.iterdir()) <= {application_name(), 'Applications', '.background', '.DS_Store', '.VolumeIcon.icns', '.fseventsd', '.Trashes'}, 'dmg-inventory')
            application = mount / application_name()
            need(application.is_dir() and not application.is_symlink(), 'dmg-application')
            measure_mac_inspection('mounted-app-signature', run, ['/usr/bin/codesign', '--verify', '--deep', '--strict', '-R', requirement + (' and identifier \"' + DESKTOP_ENVIRONMENT['appId'] + '\"' if DESKTOP_ENVIRONMENT else ''), str(application)])
            run(['/usr/bin/xcrun', 'stapler', 'validate', str(application)])
            run(['/usr/sbin/spctl', '--assess', '--type', 'execute', str(application)])
            measure_mac_inspection('mounted-content', lambda: need(
                directory_inventory(application, 'Aglit AI.app/') == zipped, 'installer-zip-payload-mismatch'))
            for extra in mount.iterdir():
                if extra.name == 'Applications':
                    need(extra.is_symlink() and os.readlink(extra) == '/Applications', 'dmg-applications-link')
                elif extra.name != application_name():
                    if extra.is_dir():
                        directory_inventory(extra)
                    else:
                        need(extra.is_file() and not extra.is_symlink(), 'dmg-extra')
                        with extra.open('rb') as data:
                            inspect_entry(extra.name, data, extra.stat().st_size, 0)
        finally:
            if mounted:
                measure_mac_inspection('dmg-unmount', run, ['/usr/bin/hdiutil', 'detach', str(mount)])

def extract_7z(program, archive, target):
    listing = run([program, 'l', '-slt', str(archive)]).decode('utf8')
    need('\n----------\n' in listing.replace('\r\n', '\n'), 'native-archive-listing')
    listing = listing.replace('\r\n', '\n').split('\n----------\n', 1)[1]
    seen = set()
    reserve = int(os.environ.get('AGLIT_INSPECTION_RESERVE_BYTES', '0'))
    expanded = 0
    for block in listing.split('\n\n'):
        fields = dict(line.split(' = ', 1) for line in block.splitlines() if ' = ' in line)
        if 'Path' in fields:
            member_name(fields['Path'].replace('\\', '/'), seen)
            need(not any(key in fields for key in ('Symbolic Link', 'Hard Link')), 'native-archive-link')
            size = fields.get('Size', '')
            if reserve and size.isdecimal():
                expanded += (int(size) + 4095) // 4096 * 4096
    # Both layers share this temporary volume. Recheck after the outer extraction
    # so that the inner archive is already charged. The live watcher stays on.
    if reserve:
        need(shutil.disk_usage(target.parent).free >= reserve + expanded,
             'windows-inspection-insufficient-disk-space')
    run([program, 'x', '-y', '-o' + str(target), str(archive)], 600)

def inspect_nsis_outer_entry(name, stream, length):
    """This role is reachable only from the native NSIS outer extraction below."""
    public_path(name)
    if not public_nsis.applies(name, TARGET_PLATFORM):
        return inspect_entry(name, stream, length, 0)
    need(count < MAX_ENTRIES and length == public_nsis.FILE_BYTES
         and total + length <= MAX_TOTAL, 'public-windows-nsis-proof-unavailable')
    # Retain the complete small occurrence once; hash and scan these same bytes.
    body = stream.read(length + 1)
    need(len(body) == length, 'entry-size')
    digest = hashlib.sha256(body).hexdigest()
    try:
        prefix = public_nsis.admitted_bytes(name, length, digest, TARGET_PLATFORM, SOURCE_LOCK_BYTES)
    except public_nsis.ProofUnavailable:
        raise Rejected('public-windows-nsis-proof-unavailable') from None
    return scan_stream(io.BytesIO(body), length, public_prefix=prefix)


def inspect_windows(installer, zipped, allow_unsigned=False, allow_desktop_profile=False):
    need(sys.platform == 'win32', 'native-windows-inspection-required')
    # No installer execution or installation. Native Authenticode is read-only.
    script = "$ErrorActionPreference='Stop';$p=[Console]::In.ReadToEnd();$s=Get-AuthenticodeSignature -LiteralPath $p;if($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch '(?:^|,\\s*)CN=\\x22?Aglit AI(?:[,\\x22]|$)'){exit 1};[Console]::Out.Write((@{subject=$s.SignerCertificate.Subject;certificateThumbprint=$s.SignerCertificate.Thumbprint.ToUpperInvariant()}|ConvertTo-Json -Compress))"
    if allow_unsigned:
        script = "$ErrorActionPreference='Stop';$p=[Console]::In.ReadToEnd();$s=Get-AuthenticodeSignature -LiteralPath $p;if($s.Status -ne 'NotSigned'){exit 1};[Console]::Out.Write('null')"
    if allow_desktop_profile and not allow_unsigned:
        proof = windows_desktop_authenticode(installer, required=True)
        with installer.open('rb') as held:
            table = pe_certificate_table(held, os.fstat(held.fileno()).st_size)
            need(table is not None, 'windows-publisher')
            scan_windows_certificate(table, proof)
        publisher = {key: proof[key] for key in ('subject', 'certificateThumbprint')}
    else:
        publisher = json.loads(run(['powershell.exe', '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], input_bytes=str(installer).encode('utf8')))
    need(publisher is None if allow_unsigned else isinstance(publisher, dict) and set(publisher) == {'subject', 'certificateThumbprint'} and isinstance(publisher['subject'], str) and 0 < len(publisher['subject']) <= 1024 and not re.search(r'[\r\n\x00]', publisher['subject']) and re.fullmatch('[A-F0-9]{40}', publisher['certificateThumbprint']), 'windows-publisher')
    encoded_publisher = json.dumps(publisher, separators=(',', ':')).encode()
    # The Desktop subject comes from the same verified certificate above, and
    # is omitted from its public receipt. Keep scanning unclassified metadata.
    if not (allow_desktop_profile and not allow_unsigned and proof['temporary']
            and windows_public_subject_ranges(table, proof) and
            publisher['subject'] == 'CN=Allen Wang, O=Allen Wang, L=Glendale, S=ca, C=US'):
        scan_stream(io.BytesIO(encoded_publisher), len(encoded_publisher))
    program = shutil.which('7z') or str(pathlib.Path(os.environ.get('ProgramFiles', r'C:\Program Files'), '7-Zip/7z.exe'))
    need(pathlib.Path(program).is_file(), 'native-7zip-required')
    with tempfile.TemporaryDirectory(prefix='aglit-release-nsis-') as temporary:
        root = pathlib.Path(temporary)
        extract_7z(program, installer, root / 'installer')
        archive = root / 'installer/$PLUGINSDIR/app-64.7z'
        need(archive.is_file() and not archive.is_symlink(), 'nsis-payload-required')
        for file in (root / 'installer').rglob('*'):
            need(not file.is_symlink(), 'nsis-link')
            if file.is_file() and file != archive:
                with file.open('rb') as data:
                    inspect_nsis_outer_entry(file.relative_to(root / 'installer').as_posix(), data, file.stat().st_size)
        extract_7z(program, archive, root / 'app')
        need(directory_inventory(root / 'app') == zipped, 'installer-zip-payload-mismatch')
    return publisher

def asset_names(version, platform, package):
    brand = 'Aglit.Customer' if package == 'host-app' else 'Aglit.' + DESKTOP_ENVIRONMENT['environment'] if DESKTOP_ENVIRONMENT else 'Aglit.AI'
    suffix = 'mac-arm64' if platform == 'mac' else 'windows-x64' if package == 'host-app' else 'win-x64'
    stem = f'{brand}-{version}-{suffix}'
    if platform == 'mac':
        return [stem + '.zip', stem + '.zip.blockmap'] if package == 'desktop-app' else [stem + '.dmg', stem + '.zip', stem + '.zip.blockmap']
    return [stem + '.exe', stem + '.exe.blockmap', stem + '.zip']

def main():
    global TARGET_PLATFORM, WINDOWS_DESKTOP_SIGNED, NATIVE_ELICITATION_CONTRACT, INSPECTION_PHASE
    need(len(sys.argv) in (6, 7), 'arguments')
    directory, package, platform, version, source = sys.argv[1:6]
    allow_unsigned = len(sys.argv) == 7
    need(not allow_unsigned or sys.argv[6] == '--allow-unsigned-windows' and platform == 'win', 'unsigned-windows-policy')
    need(package in ('desktop-app', 'host-app') and platform in ('mac', 'win') and re.fullmatch(r'\d+\.\d+\.\d+', version) and re.fullmatch('[a-f0-9]{40}', source), 'arguments')
    TARGET_PLATFORM = platform
    WINDOWS_DESKTOP_SIGNED = platform == 'win' and package == 'desktop-app' and not allow_unsigned
    INSPECTION_PHASE = 'source-configuration'
    NATIVE_ELICITATION_CONTRACT = native_elicitation.ArtifactContract(package, platform, source, need)
    source_input = sys.stdin.buffer.read(16 * 1024**2 + 1)
    if source_input:
        lock_bytes, builder_patch, owned_blobs = read_source_input(source_input, source)
        configure_desktop_environment(json.loads(source_input).get('aglitDesktopEnvironment'), owned_blobs, package)
        configure_source(source, lock_bytes, owned_blobs, builder_patch)
    else:
        raise Rejected('privacy-policy-required')
    root = pathlib.Path(directory)
    need(root.is_absolute() and root.is_dir() and not root.is_symlink(), 'canonical-release-directory')
    names = asset_names(version, platform, package)
    zip_path = root / next(name for name in names if name.endswith('.zip'))
    INSPECTION_PHASE = 'zip-inspection'
    if DESKTOP_ENVIRONMENT:
        measure_mac_inspection('zip-shape', shared_zip.inspect, str(zip_path), platform, application_name())
    else:
        measure_mac_inspection('zip-shape', shared_zip.inspect, str(zip_path), platform)
    if package == 'desktop-app' and platform == 'mac':
        connector = 'Aglit AI.app/Contents/Resources/app.asar.unpacked/node_modules/cloudflared/bin/cloudflared'
        with release_zip(zip_path) as archive:
            need(connector in archive.namelist(), 'packaged-remote-connector-missing')
            mode = archive.getinfo(connector).external_attr >> 16
            need(stat.S_ISREG(mode), 'packaged-remote-connector-not-regular')
            need(mode & stat.S_IXUSR,
                 'packaged-remote-connector-not-executable')
    with zip_path.open('rb') as data:
        inventory = measure_mac_inspection('zip-content', inspect_mac_zip_content if platform == 'mac' else inspect_zip, data)
    if package == 'desktop-app':
        need(DESKTOP_PACKAGE_METADATA_OBSERVATIONS == 1, 'desktop-environment-package-binding')
    # ditto preserves signed macOS metadata as scanned AppleDouble sidecars.
    comparison_inventory = {name: value for name, value in inventory.items() if not name.startswith('__MACOSX/')}
    if platform == 'mac':
        need(all(name.startswith('Aglit AI.app/') for name in comparison_inventory), 'mac-zip-inventory')
    INSPECTION_PHASE = 'package-binding'
    if package == 'host-app':
        marker = ('Aglit AI.app/Contents/Resources/' if platform == 'mac' else 'resources/') + 'customer-host-entry.json'
        with release_zip(zip_path) as archive:
            entry = json.loads(archive.read(marker))
        if entry.get('kind') == 'aglit-customer-controller-entry-v2':
            expected = {'kind': 'aglit-customer-controller-entry-v2',
                        'runtimeMode': 'production', 'managedIdentity': False,
                        'anywhereAccessDefault': False, 'guestActivationDefault': False,
                        'modelExecution': 'guest', 'setupAuthentication': 'native-local-os-owner',
                        'hostTaskRuntime': False, 'setupSource': 'official-vendor-image',
                        'hostUpdateProtocol': 'warm-generation-v2'}
            need(platform == 'mac' and set(entry) == set(expected) | {'sourceCommit', 'version'} and
                 all(type(entry[key]) is type(value) and entry[key] == value
                     for key, value in expected.items()) and
                 entry.get('sourceCommit') == source and entry.get('version') == version,
                 'fresh-host-source-binding')
        else:
            need(entry.get('sourceCommit') == source and entry.get('version') == version and entry.get('kind') == 'aglit-customer-controller-entry-v1' and entry.get('hostUpdateProtocol') == 'warm-generation-v1' and 'buildFlavor' not in entry, 'fresh-host-source-binding')
        host_update_protocol = entry['hostUpdateProtocol']
    else:
        need(not any(name.endswith('/customer-host-entry.json') for name in inventory), 'desktop-package-binding')
        marker = ('Aglit AI.app/Contents/Resources/' if platform == 'mac' else 'resources/') + 'app.asar.unpacked/dist-electron/desktop-app/build-info.json'
        with release_zip(zip_path) as archive:
            need(archive.getinfo(marker).file_size <= 1048576, 'bounded-build-info')
            info = json.loads(archive.read(marker))
        need(info.get('gitCommit') == source and info.get('dirty') is False and re.fullmatch('[a-f0-9]{64}', info.get('fingerprint', '')), 'desktop-source-binding')
    installer = root / names[0]
    publisher = None
    INSPECTION_PHASE = 'installer-inspection'
    if platform == 'mac' and package == 'desktop-app':
        inspect_mac_zip(zip_path)
    elif platform == 'mac':
        inspect_mac(installer, comparison_inventory, package)
    else:
        publisher = inspect_windows(installer, inventory, allow_unsigned, allow_desktop_profile=package == 'desktop-app')
    # Source/build-info and native installer identity are admitted before any
    # selected artifact methods run; application/module initialization never runs.
    INSPECTION_PHASE = 'native-elicitation'
    measure_mac_inspection('native-handler', NATIVE_ELICITATION_CONTRACT.verify)
    assets = []
    for name in names:
        INSPECTION_PHASE = 'asset-hash'
        file = root / name
        before = file.lstat()
        need(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and not file.is_symlink() and 0 < before.st_size <= MAX_FILE, 'release-asset')
        sha256, sha512 = hashlib.sha256(), hashlib.sha512()
        with file.open('rb') as data:
            while chunk := data.read(1024 * 1024):
                sha256.update(chunk)
                sha512.update(chunk)
        after = file.stat()
        need((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) == (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns), 'release-asset-changed')
        if name.endswith('.blockmap'):
            INSPECTION_PHASE = 'blockmap-inspection'
            need(before.st_size <= 16 * 1024**2, 'blockmap-size')
            with gzip.open(file, 'rb') as data:
                raw = data.read(16 * 1024**2 + 1)
            need(len(raw) <= 16 * 1024**2, 'blockmap-size')
            scan_stream(io.BytesIO(raw), len(raw))
            blockmap = json.loads(raw)
            need(isinstance(blockmap, dict) and set(blockmap) == {'version', 'files'} and blockmap['version'] == '2' and isinstance(blockmap['files'], list) and len(blockmap['files']) == 1, 'blockmap-format')
            row = blockmap['files'][0]
            need(isinstance(row, dict) and set(row) == {'name', 'offset', 'checksums', 'sizes'} and row['name'] == 'file' and row['offset'] == 0 and isinstance(row['checksums'], list) and isinstance(row['sizes'], list) and len(row['checksums']) == len(row['sizes']) and 0 < len(row['sizes']) <= 1000000, 'blockmap-format')
            need(all(isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9+/]{24}', value) for value in row['checksums']) and all(type(value) is int and value > 0 for value in row['sizes']), 'blockmap-format')
        assets.append({'name': name, 'size': before.st_size, 'sha256': sha256.hexdigest(), 'sha512': base64.b64encode(sha512.digest()).decode()})
    INSPECTION_PHASE = 'receipt'
    receipt = {'kind': 'aglit-github-release-v1', 'package': package, 'platform': platform, 'version': version, 'sourceCommit': source, 'assets': assets}
    if package == 'host-app':
        # Legacy closed receipt parsers reject this field before download/apply.
        # The exact signed package marker above must advertise the same protocol.
        receipt['hostUpdateProtocol'] = host_update_protocol
    if DESKTOP_ENVIRONMENT:
        receipt['aglitDesktopEnvironment'] = DESKTOP_ENVIRONMENT
    if platform == 'win':
        if allow_unsigned:
            receipt['windowsSigningPolicy'] = 'unsigned-user-accepted'
        elif package == 'host-app':
            receipt['publisher'] = publisher
    print(json.dumps(receipt, separators=(',', ':')))

if __name__ == '__main__':
    try:
        main()
    except Rejected as error:
        print_member_rejection(error)
        print('GitHub release rejected: ' + str(error), file=sys.stderr)
        sys.exit(1)
    except Exception as error:
        print_inspection_failure(error)
        # Archive paths, subprocess output and sensitive matches never reach logs.
        print('GitHub release rejected: inspection-incomplete', file=sys.stderr)
        sys.exit(1)
