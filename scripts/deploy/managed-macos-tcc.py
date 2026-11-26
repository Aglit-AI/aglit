#!/usr/bin/env python3

import argparse
import base64
import json
import hashlib
import os
import plistlib
import pwd
import re
import signal
import stat
import sqlite3
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path


APP_BUNDLE_ID = "ai.aglit.desktop"
HELPER_BUNDLE_ID = "ai.aglit.desktop.screen-capture-helper"
RENDERER_HELPER_BUNDLE_ID = "ai.aglit.desktop.helper.Renderer"
PACKAGED_PUBLISHER_TEAM_ID = "8DVJD3J343"
# A CLI-installed mini computer runs the ordinary Computer Use runtime from its
# own publisher, with the Screen Control helper instead of the packaged one.
CLI_PUBLISHER_TEAM_ID = "JXF6MR68Q8"
CLI_HELPER_BUNDLE_ID = "ai.aglit.screen-control"
CAPTURE_SERVICES = (
    "kTCCServiceScreenCapture",
    "kTCCServiceAudioCapture",
)
INPUT_CONTROL_SERVICES = (
    "kTCCServiceAccessibility",
    "kTCCServicePostEvent",
)
CAPTURE_CLIENT_IDS = (
    APP_BUNDLE_ID,
    HELPER_BUNDLE_ID,
    RENDERER_HELPER_BUNDLE_ID,
)
INPUT_CONTROL_CLIENT_IDS = CAPTURE_CLIENT_IDS

SYSTEM_GRANT_WRITER = r'''
import base64, json, sqlite3, sys, time
db = sys.argv[1]
grants = json.load(sys.stdin)
connection = sqlite3.connect(db, timeout=10)
try:
    columns = {row[1] for row in connection.execute("pragma table_info(access)")}
    required = {"service", "client", "client_type", "auth_value", "auth_reason", "auth_version", "csreq", "indirect_object_identifier_type", "indirect_object_identifier", "flags", "last_modified", "boot_uuid", "last_reminded"}
    if required - columns:
        raise RuntimeError("unsupported system TCC schema: " + ", ".join(sorted(required - columns)))
    connection.execute("begin immediate")
    changed = False
    for service, client, encoded in grants:
        requirement = base64.b64decode(encoded)
        current = connection.execute("select auth_value, auth_reason, csreq from access where service=? and client=? and client_type=? and indirect_object_identifier='UNUSED'", (service, client, int(client.startswith('/')))).fetchone()
        if current and current[0] == 2 and current[1] == 3 and bytes(current[2] or b'') == requirement:
            continue
        changed = True
        connection.execute("delete from access where service=? and client=? and client_type=? and indirect_object_identifier='UNUSED'", (service, client, int(client.startswith('/'))))
        now = int(time.time())
        connection.execute("insert into access (service, client, client_type, auth_value, auth_reason, auth_version, csreq, policy_id, indirect_object_identifier_type, indirect_object_identifier, indirect_object_code_identity, flags, last_modified, boot_uuid, last_reminded) values (?, ?, ?, 2, 3, 1, ?, NULL, 0, 'UNUSED', NULL, 0, ?, 'UNUSED', ?)", (service, client, int(client.startswith('/')), requirement, now, now))
    connection.commit()
    native_grant_epoch = 0
    for service, client, encoded in grants:
        expected = base64.b64decode(encoded)
        row = connection.execute("select auth_value, auth_reason, csreq, last_modified from access where service=? and client=? and client_type=? and indirect_object_identifier='UNUSED'", (service, client, int(client.startswith('/')))).fetchone()
        if not row or row[0] != 2 or row[1] != 3 or bytes(row[2] or b'') != expected:
            raise RuntimeError("system TCC grant failed verification for " + client + "/" + service)
        if client in ('com.openai.codex', 'com.openai.sky.CUAService'):
            native_grant_epoch = max(native_grant_epoch, int(row[3]))
    print(json.dumps({"success": True, "changed": changed, "grants": len(grants), "nativeGrantEpoch": native_grant_epoch}))
finally:
    connection.close()
'''


def grant_system_permissions(system_tcc_db, grants):
    payload = json.dumps([(service, client, base64.b64encode(requirement).decode('ascii'))
                          for service, client, requirement in grants])
    result = subprocess.run(
        ["sudo", "-n", "/usr/bin/python3", "-c", SYSTEM_GRANT_WRITER, str(system_tcc_db)],
        input=payload, capture_output=True, text=True, check=True, timeout=30,
    )
    return json.loads(result.stdout)


def build_grants(requirements_by_client):
    grants = []
    for service in CAPTURE_SERVICES:
        for client in CAPTURE_CLIENT_IDS:
            grants.append((service, client, requirements_by_client[client]))
    for service in INPUT_CONTROL_SERVICES:
        for client in INPUT_CONTROL_CLIENT_IDS:
            grants.append((service, client, requirements_by_client[client]))
    return grants


def run(command, timeout=15):
    return subprocess.run(command, capture_output=True, text=True, check=True, timeout=timeout)


def customer_native_hardware_model():
    """Read the kernel's bounded hw.model directly, under the current sandbox.

    Native consent services need no shell utility to prove VM hardware. A
    denied kernel read remains a denial; enrollment or environment cannot
    substitute for this observation.
    """
    import ctypes
    import errno
    try:
        native = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True)
        query = native.sysctlbyname
        query.argtypes = [ctypes.c_char_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_size_t), ctypes.c_void_p, ctypes.c_size_t]
        query.restype = ctypes.c_int
        capacity = 256
        data = ctypes.create_string_buffer(capacity)
        length = ctypes.c_size_t(capacity)
        if query(b'hw.model', data, ctypes.byref(length), None, 0) != 0:
            code = ctypes.get_errno()
            reason = 'denied' if code in (errno.EPERM, errno.EACCES) else 'unavailable'
            raise RuntimeError('Native customer hardware proof ' + reason)
        if not 2 <= length.value <= capacity or data.raw[length.value - 1] != 0:
            raise RuntimeError('Native customer hardware proof malformed')
        model = data.raw[:length.value - 1].decode('ascii')
        if not re.fullmatch(r'[A-Za-z0-9,._-]{1,127}', model):
            raise RuntimeError('Native customer hardware proof malformed')
        return model
    except (AttributeError, OSError, UnicodeError):
        raise RuntimeError('Native customer hardware proof unavailable') from None


def bundle_identifier(bundle_path):
    info_path = bundle_path / "Contents" / "Info.plist"
    with info_path.open("rb") as handle:
        value = plistlib.load(handle).get("CFBundleIdentifier")
    return value.strip() if isinstance(value, str) else ""


def signing_details(bundle_path, expected_bundle_id, expected_team_id=None):
    actual_bundle_id = bundle_identifier(bundle_path)
    if actual_bundle_id != expected_bundle_id:
        raise RuntimeError(
            f"unexpected bundle identifier for {bundle_path}: "
            f"expected {expected_bundle_id}, got {actual_bundle_id or '<missing>'}"
        )

    details = run(["/usr/bin/codesign", "-dv", "--verbose=4", str(bundle_path)])
    output = f"{details.stdout}\n{details.stderr}"
    team_line = next((line for line in output.splitlines() if line.startswith("TeamIdentifier=")), "")
    team_id = team_line.partition("=")[2].strip()
    if not team_id or team_id == "not set":
        raise RuntimeError(f"managed TCC identity must be team-signed: {bundle_path}")
    if expected_team_id and team_id != expected_team_id:
        raise RuntimeError(
            f"signing team mismatch for {bundle_path}: expected {expected_team_id}, got {team_id}"
        )

    requirement_result = run(["/usr/bin/codesign", "-dr", "-", str(bundle_path)])
    requirement_output = f"{requirement_result.stdout}\n{requirement_result.stderr}"
    requirement_line = next(
        (line for line in requirement_output.splitlines() if "designated => " in line),
        None,
    )
    if requirement_line is None:
        raise RuntimeError(f"no designated requirement for {bundle_path}")
    requirement = requirement_line.split("designated => ", 1)[1]
    with tempfile.NamedTemporaryFile() as blob_file:
        run(["/usr/bin/csreq", f"-r={requirement}", "-b", blob_file.name])
        requirement_blob = Path(blob_file.name).read_bytes()
    if not requirement_blob:
        raise RuntimeError(f"empty designated requirement blob for {bundle_path}")
    return team_id, requirement_blob


def find_capture_helpers(app_path):
    relative_paths = (
        "Contents/Resources/app/dist-electron/desktop-app/bin/screen-capture-helper.app",
        "Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper.app",
    )
    helpers = [app_path / relative_path for relative_path in relative_paths]
    existing = [helper for helper in helpers if helper.is_dir()]
    if not existing:
        raise RuntimeError(f"screen capture helper is missing from canonical app: {app_path}")
    return existing


def find_renderer_helper(app_path):
    renderer = app_path / "Contents/Frameworks/Aglit AI Helper (Renderer).app"
    if not renderer.is_dir():
        raise RuntimeError(f"Electron renderer helper is missing from canonical app: {app_path}")
    return renderer


def capture_signing_identity(app_path):
    team_id, app_requirement = signing_details(app_path, APP_BUNDLE_ID)
    helpers = {
        signing_details(helper, HELPER_BUNDLE_ID, team_id)[1]
        for helper in find_capture_helpers(app_path)
    }
    if len(helpers) != 1:
        raise RuntimeError("packaged screen capture helpers do not share one stable identity")
    _, renderer_requirement = signing_details(
        find_renderer_helper(app_path), RENDERER_HELPER_BUNDLE_ID, team_id
    )
    return team_id, {
        APP_BUNDLE_ID: app_requirement,
        HELPER_BUNDLE_ID: next(iter(helpers)),
        RENDERER_HELPER_BUNDLE_ID: renderer_requirement,
    }


def ensure_native_codex_app():
    """Bootstrap missing signed helper resources; preserve installed apps and profiles."""
    import tempfile
    for app in (Path('/Applications/Codex.app'), Path('/Applications/ChatGPT.app')):
        if app.is_dir() and bundle_identifier(app) == 'com.openai.codex':
            run(['/usr/bin/codesign', '--verify', '--deep', '--strict', str(app)], timeout=40)
            signing_details(app, 'com.openai.codex', '2DC432GLL2')
            return
    destination = Path('/Applications/Codex.app')
    if destination.exists() or destination.is_symlink():
        raise RuntimeError('Native Codex destination is occupied; refusing replacement')
    with tempfile.TemporaryDirectory(prefix='aglit-codex-bootstrap-') as work:
        root = Path(work)
        image, mount = root / 'Codex.dmg', root / 'mounted'
        run(['/usr/bin/curl', '--fail', '--location', '--proto', '=https', '--proto-redir', '=https',
             '--connect-timeout', '15', '--max-time', '180', '--output', str(image),
             'https://persistent.oaistatic.com/codex-app-prod/Codex.dmg'], timeout=190)
        run(['/usr/bin/hdiutil', 'attach', '-readonly', '-nobrowse', '-mountpoint', str(mount), str(image)], timeout=40)
        try:
            source = next((mount / name for name in ('Codex.app', 'ChatGPT.app')
                           if (mount / name).is_dir() and bundle_identifier(mount / name) == 'com.openai.codex'), None)
            if source is None:
                raise RuntimeError('Official native app image has no verified Codex bundle')
            run(['/usr/bin/codesign', '--verify', '--deep', '--strict', str(source)], timeout=40)
            signing_details(source, 'com.openai.codex', '2DC432GLL2')
            run(['/usr/sbin/spctl', '--assess', '--type', 'execute', str(source)], timeout=40)
            with tempfile.TemporaryDirectory(prefix='.aglit-codex-bootstrap-', dir='/Applications') as stage:
                candidate = Path(stage) / 'Codex.app'
                run(['/usr/bin/ditto', str(source), str(candidate)], timeout=90)
                run(['/usr/bin/codesign', '--verify', '--deep', '--strict', str(candidate)], timeout=40)
                signing_details(candidate, 'com.openai.codex', '2DC432GLL2')
                if destination.exists() or destination.is_symlink():
                    raise RuntimeError('Native Codex destination changed during bootstrap')
                os.rename(candidate, destination)
        finally:
            run(['/usr/bin/hdiutil', 'detach', str(mount)], timeout=30)


def prepare_native_control_assets(app, version):
    """Materialize signed vendor assets only; never copy accounts or user profiles."""
    import shutil
    resources = app / 'Contents/Resources'
    vendor = resources / 'plugins/openai-bundled'
    unified = vendor / 'plugins/unified-computer-use'
    manifest = json.loads((unified / '.codex-plugin/plugin.json').read_text())
    if manifest.get('name') != 'unified-computer-use' or manifest.get('version') != version:
        raise RuntimeError('Native computer plugin version differs from reviewed app')
    # Native app launches rewrite their own cache. Aglit's public plugin assets
    # belong to the provider home already preferred by the managed runtime.
    home = Path.home() / 'Library/Application Support/Aglit AI/codex-home/.codex'
    for directory in (home, *home.parents):
        if (directory == Path.home() or Path.home() in directory.parents) and directory.is_symlink():
            raise RuntimeError('Unsafe native plugin provider home')
    marketplace = home / '.tmp/bundled-marketplaces/openai-bundled'
    cache = home / ('plugins/cache/openai-bundled/unified-computer-use/' + version)
    for destination in (marketplace.parent, cache.parent):
        for directory in reversed((destination, *destination.parents)):
            if directory == home or home in directory.parents:
                if directory.is_symlink():
                    raise RuntimeError('Unsafe native plugin asset directory')
                directory.mkdir(mode=0o700, exist_ok=True)
                if directory.stat().st_uid != os.getuid() or directory.stat().st_mode & 0o022:
                    raise RuntimeError('Unprotected native plugin asset directory')
    # Signed resource links may resolve only inside the verified app bundle.
    app_root = app.resolve()
    for entry in vendor.rglob('*'):
        if entry.is_symlink() and not entry.resolve().is_relative_to(app_root):
            raise RuntimeError('Native plugin resource link escapes signed app')
    if not marketplace.exists():
        stage = Path(tempfile.mkdtemp(prefix='.native-marketplace-', dir=str(marketplace.parent)))
        try:
            shutil.copytree(vendor, stage / 'assets', symlinks=True)
            os.rename(stage / 'assets', marketplace)
        finally:
            shutil.rmtree(stage)
    if not cache.exists():
        node_root = resources / 'cua_node'
        modules = node_root / 'lib/node_modules'
        node = node_root / 'bin/node'
        entry = modules / '@oai/cua-repl/bin/cua-repl.mjs'
        sky = modules / '@oai/sky/Codex Computer Use.app'
        cli = resources / 'codex-cli/CodexCLI.app/Contents/MacOS/codex'
        if not cli.is_file():
            cli = resources / 'codex-cli/bin/codex'
        if any(not path.exists() for path in (node, entry, sky, cli)):
            raise RuntimeError('Signed native computer runtime assets are missing')
        config = json.loads((unified / '.mcp.json').read_text())
        server = config['mcpServers']['cua_repl']
        server.update(command=str(node), args=[str(entry)], enabled=True, env_vars=[])
        server['env'] = {
            'NODE_REPL_NATIVE_PIPE_CONNECT_TIMEOUT_MS': '1000',
            'NODE_REPL_NODE_MODULE_DIRS': str(modules),
            'NODE_REPL_NODE_PATH': str(node),
            'NODE_REPL_TRUSTED_CODE_PATHS': str(home) + os.pathsep + str(modules),
            'CODEX_HOME': str(home),
            'BROWSER_USE_AVAILABLE_BACKENDS': 'chrome',
            'BROWSER_USE_TINYSKY_ENABLED': '1',
            'BROWSER_USE_CODEX_APP_BUILD_FLAVOR': 'prod',
            'BROWSER_USE_CODEX_APP_VERSION': version,
            'NODE_REPL_TRUSTED_SERVICES': json.dumps({'browser': '@oai/browser-desktop/service', 'sky': '@oai/sky/service'}),
            'SKY_CUA_SERVICE_PATH': str(sky),
            'CODEX_CLI_PATH': str(cli),
            'CUA_REPL_NODE_REPL_PATH': str(node_root / 'bin/node_repl'),
            'CUA_REPL_ENABLED_SURFACES': 'browser,computer',
        }
        stage = Path(tempfile.mkdtemp(prefix='.native-plugin-', dir=str(cache.parent)))
        try:
            shutil.copytree(unified, stage / 'assets', symlinks=True)
            mcp_path = stage / 'assets/.mcp.json'
            mcp_path.chmod(0o600)
            mcp_path.write_text(json.dumps(config))
            os.rename(stage / 'assets', cache)
        finally:
            shutil.rmtree(stage)
    if marketplace.is_symlink() or cache.is_symlink():
        raise RuntimeError('Unsafe native plugin asset destination')
    return {'prepared': True, 'version': version, 'credentialFilesCreated': False}


def install_native_browser_host():
    """Register the official signed Chrome host without native credentials or restarts."""
    import hashlib
    import shutil
    app = next((p for p in (Path('/Applications/Codex.app'), Path('/Applications/ChatGPT.app'))
                if p.is_dir() and bundle_identifier(p) == 'com.openai.codex'), None)
    if app is None:
        raise RuntimeError('Verified native Codex app is missing')
    run(['/usr/bin/codesign', '--verify', '--deep', '--strict', str(app)], timeout=30)
    signing_details(app, 'com.openai.codex', '2DC432GLL2')
    source = app / 'Contents/Resources/plugins/openai-bundled/plugins/chrome'
    reviewed_versions = {
        '26.930.51102': {
            'scripts/installManifest.mjs': 'f7d4fc58852ecffb17d1333598a3236936610918ad311e4e48305cfb89ced973',
            'scripts/browser-client.mjs': '9c76ccc49ffef8d9082989e5c022f50a57d189fc84f1a12ce31678bde2f85367',
        },
        '26.1007.30912': {
            'scripts/installManifest.mjs': 'ad99f90b9a50203fe656413546f2050982ab88215b0227ebe53120f1d99d03b6',
            'scripts/browser-client.mjs': 'ce253a7fdaaac7f1845283be71a57510feda7422e7e7b2194a72eb2b2ba1522e',
        },
        '26.1007.71326': {
            'scripts/installManifest.mjs': 'ad99f90b9a50203fe656413546f2050982ab88215b0227ebe53120f1d99d03b6',
            'scripts/browser-client.mjs': 'ce253a7fdaaac7f1845283be71a57510feda7422e7e7b2194a72eb2b2ba1522e',
        },
        # Official signed macOS app 26.1027.30824. Installer registers the signed
        # native host and explicit runtime paths; browser client uses the trusted
        # REPL browser RPC. No account/config credentials are imported.
        '26.1027.30824': {
            'scripts/installManifest.mjs': '2a1daeb3a0de6f66efe13ae757a0ef20f383ef044420b460424d9402c4eb589e',
            'scripts/browser-client.mjs': '2af7c75a9d7c880fae2a80b6e1da65ab6e002158ff10e4a6bd8fa7b584a8d9b2',
        },
    }
    manifest = json.loads((source / '.codex-plugin/plugin.json').read_text())
    version = manifest.get('version')
    if manifest.get('name') != 'chrome' or not isinstance(version, str) or version not in reviewed_versions:
        raise RuntimeError('Installed native Chrome bootstrap version requires review')
    expected = reviewed_versions[version]
    for relative, digest in expected.items():
        if hashlib.sha256((source / relative).read_bytes()).hexdigest() != digest:
            raise RuntimeError('Installed native Chrome bootstrap bytes require review: ' + relative)
    import platform
    arch = {'arm64': 'arm64', 'x86_64': 'x64'}.get(platform.machine())
    if not arch:
        raise RuntimeError('Unsupported native Chrome host architecture')
    relative_host = 'extension-host/macos/' + arch + '/ChatGPT for Chrome'
    run(['/usr/bin/codesign', '--verify', '--strict', str(source / relative_host)], timeout=20)
    details = run(['/usr/bin/codesign', '-dv', '--verbose=2', str(source / relative_host)])
    signature = details.stdout + details.stderr
    if 'Identifier=extension-host\n' not in signature or 'TeamIdentifier=2DC432GLL2\n' not in signature:
        raise RuntimeError('Native Chrome host signing identity differs')
    # Register persistent owned resources, never a temporary marketplace path.
    destination = Path.home() / ('.aglit-ai/native-browser-host/chrome-' + version)
    for directory in (destination.parent.parent, destination.parent, destination):
        if directory.is_symlink():
            raise RuntimeError('Unsafe native browser host directory')
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        if directory.stat().st_uid != os.getuid() or directory.stat().st_mode & 0o022:
            raise RuntimeError('Unprotected native browser host directory')
    for relative in [*expected, relative_host]:
        target = destination / relative
        for parent in reversed(target.parents):
            if parent == destination or destination in parent.parents:
                if parent.is_symlink():
                    raise RuntimeError('Unsafe native browser host resource directory')
                parent.mkdir(mode=0o700, exist_ok=True)
                if parent.stat().st_uid != os.getuid() or parent.stat().st_mode & 0o022:
                    raise RuntimeError('Unprotected native browser host resource directory')
        if target.is_symlink() or target.parent.is_symlink():
            raise RuntimeError('Unsafe native browser host resource')
        if target.exists():
            if target.read_bytes() != (source / relative).read_bytes():
                raise RuntimeError('Existing native browser host resource differs')
        else:
            shutil.copy2(source / relative, target)
    resources = app / 'Contents/Resources'
    paths = {'nodePath': str(resources / 'cua_node/bin/node'),
             'nodeReplPath': str(resources / 'cua_node/bin/node_repl'),
             'codexCliPath': str(resources / 'codex-cli/bin/codex')}
    if any(not Path(value).is_file() for value in paths.values()):
        raise RuntimeError('Native browser runtime resources are missing')
    code = ('const {install}=await import(' + json.dumps((destination / 'scripts/installManifest.mjs').as_uri())
            + '); await install({appServerRuntimePaths:' + json.dumps(paths) + '});')
    run([paths['nodePath'], '--input-type=module', '-e', code], timeout=25)
    installed = Path.home() / 'Library/Application Support/Google/Chrome/NativeMessagingHosts/com.openai.codexextension.json'
    record = json.loads(installed.read_text())
    if record.get('path') != str(destination / relative_host) or 'chrome-extension://hehggadaopoacecdllhhajmbjkdcmajg/' not in record.get('allowed_origins', []):
        raise RuntimeError('Native Chrome host registration did not match')
    assets = prepare_native_control_assets(app, version)
    return {'registered': True, 'version': manifest['version'], 'nativeControlAssets': assets, 'credentialFilesCreated': False}


def native_codex_grants(required=False):
    # Trust exact installed OpenAI bundles, never a caller-supplied executable/id.
    apps = [p for p in (Path("/Applications/ChatGPT.app"), Path("/Applications/Codex.app"),
                         Path.home() / "Applications/ChatGPT.app", Path.home() / "Applications/Codex.app")
            if p.is_dir() and bundle_identifier(p) == "com.openai.codex"]
    if not apps:
        if required:
            raise RuntimeError("Native Codex app (com.openai.codex) is missing; install its verified signed bundle before permission bootstrap")
        return []
    grants = []
    requirements = {}
    for app in apps:
        run(["/usr/bin/codesign", "--verify", "--deep", "--strict", str(app)], timeout=None)
        _, app_requirement = signing_details(app, "com.openai.codex", "2DC432GLL2")
        helper = app / "Contents/Resources/cua_node/lib/node_modules/@oai/sky/Codex Computer Use.app"
        if not helper.is_dir():
            raise RuntimeError("Native Codex computer helper is missing from verified app: " + str(app))
        _, helper_requirement = signing_details(helper, "com.openai.sky.CUAService", "2DC432GLL2")
        for client, requirement in (("com.openai.codex", app_requirement), ("com.openai.sky.CUAService", helper_requirement)):
            if client in requirements and requirements[client] != requirement:
                raise RuntimeError("Conflicting installed native Codex signing requirements for " + client)
            requirements[client] = requirement
            for service in ("kTCCServiceScreenCapture", *INPUT_CONTROL_SERVICES):
                grant = (service, client, requirement)
                if grant not in grants:
                    grants.append(grant)
    return grants


def latest_native_grant_epoch(tcc_db, grants):
    with sqlite3.connect(str(tcc_db), timeout=10) as connection:
        epochs = [0]
        for service, client, _ in grants:
            if client not in ("com.openai.codex", "com.openai.sky.CUAService"):
                continue
            row = connection.execute(
                "select last_modified from access where service=? and client=? "
                "and client_type=0 and indirect_object_identifier='UNUSED'",
                (service, client),
            ).fetchone()
            if row:
                epochs.append(int(row[0]))
        return max(epochs)


def refresh_native_codex_helpers(grant_epoch):
    """Retire pre-grant helpers so their next normal launch reads new TCC grants.

    Do not relaunch Codex, change its saved sessions, or force-terminate a helper. The
    native owner starts a fresh helper when it next needs computer control.
    """
    bundles = [Path.home() / ".codex/computer-use/Codex Computer Use.app"]
    bundles.extend(app / "Contents/Resources/cua_node/lib/node_modules/@oai/sky/Codex Computer Use.app"
                   for app in (Path("/Applications/ChatGPT.app"), Path("/Applications/Codex.app"),
                               Path.home() / "Applications/ChatGPT.app", Path.home() / "Applications/Codex.app"))
    executables = set()
    for bundle in bundles:
        if not bundle.is_dir():
            continue
        run(["/usr/bin/codesign", "--verify", "--strict", str(bundle)], timeout=30)
        signing_details(bundle, "com.openai.sky.CUAService", "2DC432GLL2")
        executables.add(str(bundle / "Contents/MacOS/SkyComputerUseService"))

    def active_helpers():
        result = subprocess.run(
            ["/bin/ps", "-axo", "pid=,uid=,stat=,lstart=,comm="],
            env={**os.environ, "LC_ALL": "C"}, capture_output=True, text=True,
            check=True, timeout=15,
        )
        matches = {}
        for line in result.stdout.splitlines():
            parts = line.strip().split(None, 8)
            if (len(parts) == 9 and parts[0].isdigit() and parts[1].isdigit()
                    and int(parts[1]) == os.getuid() and not parts[2].startswith("Z")
                    and parts[8] in executables):
                started = time.mktime(time.strptime(" ".join(parts[3:8]), "%a %b %d %H:%M:%S %Y"))
                if started <= grant_epoch:
                    matches[int(parts[0])] = (parts[8], started)
        return matches

    previous = active_helpers()
    for pid, executable in previous.items():
        if active_helpers().get(pid) != executable:
            continue
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    deadline = time.monotonic() + 30
    remaining = {pid for pid, identity in active_helpers().items() if previous.get(pid) == identity}
    while remaining and time.monotonic() < deadline:
        time.sleep(0.25)
        remaining = {pid for pid, identity in active_helpers().items() if previous.get(pid) == identity}
    if remaining:
        raise RuntimeError("Native Codex helper did not refresh after verified grants: "
                           + ", ".join(str(pid) for pid in sorted(remaining)))
    return {"retiredHelperPids": sorted(previous), "mainAppRestarted": False}


def verify_capture_signing_continuity(app_path, candidate_path):
    current_team, current_requirements = capture_signing_identity(app_path)
    candidate_team, candidate_requirements = capture_signing_identity(candidate_path)
    changed = [client for client in CAPTURE_CLIENT_IDS
               if current_requirements[client] != candidate_requirements[client]]
    if current_team != candidate_team or changed:
        raise RuntimeError(
            "Refusing permission identity change during deploy: " + ", ".join(changed or ["signing team"])
            + ". Preserve the existing signed identity; permission migration requires explicit setup."
        )
    return current_team


def repair_supervisor_launch_identity(plist_path, app_path):
    if not plist_path.is_file():
        raise RuntimeError(f"managed supervisor LaunchAgent is missing: {plist_path}")
    with plist_path.open("rb") as handle:
        payload = plistlib.load(handle)
    arguments = list(payload.get("ProgramArguments") or [])
    if "--aglit-runtime-supervisor" not in arguments:
        raise RuntimeError(f"managed LaunchAgent is not a runtime supervisor: {plist_path}")
    expected_executable = str(app_path / "Contents" / "MacOS" / "Aglit AI")
    if arguments and arguments[0] == expected_executable:
        return False
    if not arguments:
        raise RuntimeError(f"managed supervisor LaunchAgent has no executable: {plist_path}")
    arguments[0] = expected_executable
    payload["ProgramArguments"] = arguments
    mode = plist_path.stat().st_mode & 0o777
    temporary_path = plist_path.with_suffix(plist_path.suffix + ".tmp")
    with temporary_path.open("wb") as handle:
        plistlib.dump(payload, handle, sort_keys=True)
        handle.flush()
        os.fsync(handle.fileno())
    os.chmod(temporary_path, mode)
    os.replace(temporary_path, plist_path)
    return True


def access_columns(connection):
    return {row[1] for row in connection.execute("pragma table_info(access)")}


def grant_permissions(tcc_db, grants):
    connection = sqlite3.connect(str(tcc_db), timeout=10)
    changed = False
    try:
        columns = access_columns(connection)
        required = {
            "service",
            "client",
            "client_type",
            "auth_value",
            "auth_reason",
            "auth_version",
            "csreq",
            "indirect_object_identifier_type",
            "indirect_object_identifier",
            "flags",
            "last_modified",
        }
        missing = sorted(required - columns)
        if missing:
            raise RuntimeError(f"unsupported TCC access schema; missing columns: {', '.join(missing)}")

        now = int(time.time())
        connection.execute("begin immediate")
        for service, client, csreq in grants:
            existing = connection.execute(
                "select auth_value, auth_reason, csreq from access where service=? and client=? "
                "and client_type=? and indirect_object_identifier='UNUSED'",
                (service, client, int(client.startswith('/'))),
            ).fetchone()
            if (
                existing is not None
                and existing[0] == 2
                and existing[1] == 3
                and bytes(existing[2] or b"") == csreq
            ):
                continue
            changed = True
            connection.execute(
                "delete from access where service=? and client=? and client_type=? "
                "and indirect_object_identifier='UNUSED'",
                (service, client, int(client.startswith('/'))),
            )
            connection.execute(
                """
                insert into access (
                    service, client, client_type, auth_value, auth_reason, auth_version,
                    csreq, policy_id, indirect_object_identifier_type,
                    indirect_object_identifier, indirect_object_code_identity, flags,
                    last_modified, boot_uuid, last_reminded
                ) values (?, ?, ?, 2, 3, 1, ?, NULL, 0, 'UNUSED', NULL, 0, ?, 'UNUSED', ?)
                """,
                (service, client, int(client.startswith('/')), csreq, now, now),
            )
        connection.commit()
    finally:
        connection.close()
    return changed


def reload_user_tccd():
    uid = os.getuid()
    result = subprocess.run(
        ["/usr/bin/pkill", "-TERM", "-u", str(uid), "-x", "tccd"],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode not in (0, 1):
        raise RuntimeError(f"failed to reload user tccd: {result.stderr.strip() or result.returncode}")
    deadline = time.time() + 10
    while time.time() < deadline:
        probe = subprocess.run(
            ["/usr/bin/pgrep", "-u", str(uid), "-x", "tccd"],
            capture_output=True,
            text=True,
            check=False,
        )
        if probe.returncode == 0:
            return
        time.sleep(0.25)
    raise RuntimeError("user tccd did not restart after managed permission reload")


def permission_dialog_pids(uid):
    result = subprocess.run(
        ["/usr/bin/pgrep", "-u", str(uid), "-x", "universalAccessAuthWarn"],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode == 1:
        return set()
    if result.returncode != 0:
        raise RuntimeError(
            "failed to inspect stale managed permission dialogs: "
            + (result.stderr.strip() or str(result.returncode))
        )
    return {int(line) for line in result.stdout.splitlines() if line.strip().isdigit()}


def wait_for_permission_dialog_exit(uid, pids, timeout):
    deadline = time.monotonic() + timeout
    remaining = set(pids) & permission_dialog_pids(uid)
    while remaining and time.monotonic() < deadline:
        time.sleep(0.1)
        remaining &= permission_dialog_pids(uid)
    return remaining


def dismiss_stale_permission_dialogs(ignore_pids=None, settle_seconds=2.0, term_timeout=2.0):
    """Terminate only Apple's stale warning process after managed grants verify.

    This never interacts with dialog controls, so it cannot select Deny. A short
    settle window catches a warning launched asynchronously by the tccd reload.
    """
    uid = os.getuid()
    ignored = set(ignore_pids or ())
    settle_deadline = time.monotonic() + settle_seconds
    terminated = set()
    force_killed = set()

    while True:
        pids = permission_dialog_pids(uid) - ignored
        new_pids = pids - terminated
        for pid in sorted(new_pids):
            try:
                os.kill(pid, 15)
            except ProcessLookupError:
                continue
        terminated.update(new_pids)

        remaining = wait_for_permission_dialog_exit(uid, new_pids, term_timeout)
        for pid in sorted(remaining):
            # Re-check exact-name membership before escalation to avoid PID reuse.
            if pid not in permission_dialog_pids(uid):
                continue
            try:
                os.kill(pid, 9)
                force_killed.add(pid)
            except ProcessLookupError:
                continue
        if remaining:
            stubborn = wait_for_permission_dialog_exit(uid, remaining, 1.0)
            if stubborn:
                raise RuntimeError(
                    "stale managed permission dialog did not exit: "
                    + ", ".join(str(pid) for pid in sorted(stubborn))
                )

        if time.monotonic() >= settle_deadline:
            late_pids = permission_dialog_pids(uid) - terminated - ignored
            if not late_pids:
                break
            continue
        time.sleep(0.1)

    return {
        "dismissed": bool(terminated),
        "terminatedPids": sorted(terminated),
        "forceKilledPids": sorted(force_killed),
    }


def customer_automation_prompt(texts, button_labels, app_name="Aglit AI"):
    """Recognize only this app's observed, fixed Automation targets."""
    usage = 'Aglit needs to control other apps for desktop automation workflows.'
    if (button_labels not in ({'Allow', "Don't Allow"}, {'Allow', 'Don’t Allow'}) or usage not in texts):
        return None
    for target, prompt in (('System Events', 'automation-system-events'),
                           ('Google Chrome', 'automation-google-chrome')):
        title = f'“{app_name}” wants access to control “{target}”.'
        body = f'Allowing control will provide access to documents and data in “{target}”, and to perform actions within that app.'
        if ((title in texts and body in texts) or title + ' ' + body in texts or title + '\n' + body in texts):
            return prompt
    return None


def resolve_customer_native_prompts(names, probe_only=False, settle_first_login=False):
    """Use existing AX consent to resolve only enrolled native startup prompts."""
    import ctypes
    if os.getuid() != 501 or not re.fullmatch(r'VirtualMac[0-9,]+', customer_native_hardware_model()):
        raise RuntimeError('Original customer desktop VM required')
    owner_file = Path.home() / 'Library/Application Support/Aglit Customer Guest/profile/native-local-owner.json'
    info = owner_file.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != 501 or info.st_mode & 0o077 or
            info.st_nlink != 1 or not 0 < info.st_size <= 4096 or owner_file.resolve() != owner_file):
        raise RuntimeError('Private customer prompt enrollment required')
    owner_bytes = owner_file.read_bytes()
    development_scope = None
    def validate_admission():
        checked_owner, checked_bytes, app, capture_requirement = customer_guest_capture_scope()
        if checked_owner != owner_file or checked_bytes != owner_bytes:
            raise RuntimeError('Customer prompt enrollment changed')
        helper_bundle_id, publisher = customer_guest_publisher(app)
        verify_permissions(customer_capture_tcc_database(),
                           [('kTCCServiceScreenCapture', helper_bundle_id, capture_requirement)])
        if app.is_dir():
            run(['/usr/bin/codesign', '--verify', '--deep', '--strict', '-R',
                 '=identifier "ai.aglit.desktop" and anchor apple generic and certificate leaf[subject.OU] = "' + publisher + '"', str(app)], timeout=None)
            node = app / 'Contents/Resources/app.asar.unpacked/dist-electron/runtime/node'
            if node.resolve() != node or node.stat().st_uid != 501 or node.stat().st_mode & 0o022:
                raise RuntimeError('Original installed customer launcher required')
            run(['/usr/bin/codesign', '--verify', '--strict', '-R',
                 '=anchor apple generic and certificate leaf[subject.OU] = "' + publisher + '"', str(node)])
        else:
            node, _ = customer_development_launcher()
        customer_bootstrap_launcher_ancestor(node)
        if development_scope is not None:
            if customer_development_app_scope(owner_file, owner_bytes, required=True) != development_scope:
                raise RuntimeError('Original development permission scope changed')
        if 'Codex Computer Use' in names:
            verify_native_capture_consent_identity(customer_capture_tcc_database())
    legacy_receipt = owner_file.parent / 'first-login-assistant.json'
    owner_sha256 = hashlib.sha256(owner_bytes).hexdigest()
    legacy_expected = {'kind': 'customer-first-login-assistant-v1', 'ownerSha256': owner_sha256, 'state': 'settled'}
    first_login_receipt = owner_file.parent / 'first-login-assistant-v2.json'
    first_login_expected = {'kind': 'customer-first-login-assistant-v2', 'ownerSha256': owner_sha256, 'state': 'complete'}
    def held_receipt(file, expected):
        if not (file.exists() or file.is_symlink()):
            return False
        info = file.lstat()
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != 501 or info.st_mode & 0o077 or
                info.st_nlink != 1 or info.st_size > 4096 or file.resolve() != file or json.loads(file.read_text()) != expected):
            raise RuntimeError('Original first-login assistant receipt required')
        return True
    legacy_update_choice = settle_first_login and held_receipt(legacy_receipt, legacy_expected)
    if settle_first_login and held_receipt(first_login_receipt, first_login_expected):
        return {'settledFirstLoginAssistants': 0}
    admitted = False
    first_login_actions = set()
    uncertain_first_login_action = None
    first_login_pid = None
    first_login_verified_pid = None
    original_parent = os.getppid()
    def closed_first_login():
        if owner_file.read_bytes() != owner_bytes:
            raise RuntimeError('Original initial assistant enrollment changed')
        if not first_login_actions and not legacy_update_choice:
            return 0
        validate_admission()
        descriptor = os.open(first_login_receipt, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(descriptor, 'w') as output:
            json.dump(first_login_expected, output, sort_keys=True)
        return 1
    if settle_first_login:
        # An already completed first login has no UI to inspect or authorize.
        # Keep the exact AX admission below for any still-running assistant.
        observed = subprocess.run(['/usr/bin/pgrep', '-u', '501', '-x', 'Setup Assistant'],
                                  capture_output=True, text=True, timeout=10)
        if observed.returncode == 1 and not observed.stdout.strip():
            if os.getppid() != original_parent or owner_file.read_bytes() != owner_bytes:
                raise RuntimeError('Original customer bootstrap lifecycle changed')
            return {'settledFirstLoginAssistants': closed_first_login()}
        if observed.returncode or len(observed.stdout.split()) != 1:
            raise RuntimeError('Original customer notification process required')
    core = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    ax = ctypes.CDLL('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices')
    ax.AXIsProcessTrusted.restype = ctypes.c_bool
    if not ax.AXIsProcessTrusted():
        raise RuntimeError('Existing customer native Accessibility consent required')
    core.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]
    core.CFStringCreateWithCString.restype = ctypes.c_void_p
    core.CFRelease.argtypes = [ctypes.c_void_p]
    core.CFRetain.argtypes = [ctypes.c_void_p]; core.CFRetain.restype = ctypes.c_void_p
    core.CFEqual.argtypes = [ctypes.c_void_p, ctypes.c_void_p]; core.CFEqual.restype = ctypes.c_bool
    core.CFGetTypeID.argtypes = [ctypes.c_void_p]; core.CFGetTypeID.restype = ctypes.c_ulong
    core.CFStringGetTypeID.restype = ctypes.c_ulong; core.CFArrayGetTypeID.restype = ctypes.c_ulong
    core.CFStringGetCString.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_long, ctypes.c_uint32]
    core.CFStringGetCString.restype = ctypes.c_bool
    core.CFArrayGetCount.argtypes = [ctypes.c_void_p]; core.CFArrayGetCount.restype = ctypes.c_long
    core.CFArrayGetValueAtIndex.argtypes = [ctypes.c_void_p, ctypes.c_long]
    core.CFArrayGetValueAtIndex.restype = ctypes.c_void_p
    ax.AXUIElementCreateApplication.argtypes = [ctypes.c_int32]; ax.AXUIElementCreateApplication.restype = ctypes.c_void_p
    ax.AXUIElementCopyAttributeValue.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
    ax.AXUIElementCopyAttributeValue.restype = ctypes.c_int32
    ax.AXUIElementCopyActionNames.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
    ax.AXUIElementCopyActionNames.restype = ctypes.c_int32
    ax.AXUIElementPerformAction.argtypes = [ctypes.c_void_p, ctypes.c_void_p]; ax.AXUIElementPerformAction.restype = ctypes.c_int32
    ax.AXUIElementSetMessagingTimeout.argtypes = [ctypes.c_void_p, ctypes.c_float]
    attributes = {name: core.CFStringCreateWithCString(None, name.encode(), 0x08000100)
                  for name in ('AXRole', 'AXSubrole', 'AXTitle', 'AXDescription', 'AXValue', 'AXChildren', 'AXWindows', 'AXFocusedWindow')}
    def copy(element, name):
        value = ctypes.c_void_p()
        return value.value if ax.AXUIElementCopyAttributeValue(element, attributes[name], ctypes.byref(value)) == 0 else None
    def string(value):
        buffer = ctypes.create_string_buffer(1024)
        return (buffer.value.decode() if core.CFGetTypeID(value) == core.CFStringGetTypeID() and
                core.CFStringGetCString(value, buffer, len(buffer), 0x08000100) else '')
    def text(element, name):
        if name == 'AXValue' and text(element, 'AXSubrole') == 'AXSecureTextField':
            return ''
        value = copy(element, name)
        if not value:
            return ''
        try:
            return string(value)
        finally:
            core.CFRelease(value)
    if not settle_first_login:
        development_scope = customer_development_app_scope(owner_file, owner_bytes)
        if development_scope is not None:
            names = list(dict.fromkeys([*names, 'Aglit AI (Dev)']))
    capture_prompts = {f'“{name}” is requesting to bypass the system private window picker and directly access your screen and audio.' for name in names}
    network_prompts = {f'Allow “{name}” to find devices on local networks?'
                       for name in ('node', 'Aglit AI', *(('Aglit Computer Use',) if 'Aglit Computer Use' in names else ()))}
    center = Path('/System/Library/CoreServices/Setup Assistant.app' if settle_first_login else '/System/Library/CoreServices/UserNotificationCenter.app')
    process_name = 'Setup Assistant' if settle_first_login else 'UserNotificationCenter'
    bundle_id = 'com.apple.SetupAssistant' if settle_first_login else 'com.apple.UserNotificationCenter'
    allowed = 0
    pressed_window = None
    pressed_prompt = None
    consent_settled = False
    focused_role = ''
    focused_exists = False
    try:
        for _ in (iter(int, 1) if settle_first_login else range(16)):
            if os.getppid() != original_parent or owner_file.read_bytes() != owner_bytes:
                raise RuntimeError('Original customer bootstrap lifecycle changed')
            observed = subprocess.run(['/usr/bin/pgrep', '-u', '501', '-x', process_name], capture_output=True, text=True)
            if observed.returncode == 1:
                if settle_first_login:
                    return {'settledFirstLoginAssistants': closed_first_login()}
                if pressed_window is not None:
                    allowed += 1
                    core.CFRelease(pressed_window)
                    pressed_window = None
                    pressed_prompt = None
                consent_settled = True
                break
            if observed.returncode or len(observed.stdout.split()) != 1:
                raise RuntimeError('Original customer notification process required')
            pid = int(observed.stdout.strip())
            if settle_first_login:
                if first_login_pid is not None and first_login_pid != pid:
                    raise RuntimeError('Original initial assistant process changed')
                first_login_pid = pid
            native = ctypes.CDLL('/usr/lib/libproc.dylib')
            native.proc_pidpath.argtypes = [ctypes.c_int32, ctypes.c_void_p, ctypes.c_uint32]; native.proc_pidpath.restype = ctypes.c_int32
            image = ctypes.create_string_buffer(4096)
            image_length = native.proc_pidpath(pid, image, len(image))
            if image_length <= 0:
                # Get Started can close the already admitted original process
                # between pgrep and proc_pidpath. Require native exit, not an
                # inaccessible image or a replacement process, before completion.
                exited = False
                if settle_first_login and first_login_verified_pid == pid:
                    try:
                        os.kill(pid, 0)
                    except ProcessLookupError:
                        exited = True
                    except PermissionError:
                        pass
                    absent = subprocess.run(['/usr/bin/pgrep', '-u', '501', '-x', process_name], capture_output=True, text=True)
                    if exited and absent.returncode == 1 and not absent.stdout.strip():
                        return {'settledFirstLoginAssistants': closed_first_login()}
                raise RuntimeError('Original Apple notification image required')
            if os.fsdecode(image.value) != str(center / 'Contents/MacOS' / process_name):
                raise RuntimeError('Original Apple notification image required')
            run(['/usr/bin/codesign', '--verify', '--strict', '-R', '=identifier "' + bundle_id + '" and anchor apple', str(center)])
            if settle_first_login:
                first_login_verified_pid = pid
            application = ax.AXUIElementCreateApplication(pid)
            if not application:
                raise RuntimeError('Native customer notification unavailable')
            ax.AXUIElementSetMessagingTimeout(application, 1.0)
            windows = copy(application, 'AXWindows')
            focused = copy(application, 'AXFocusedWindow')
            focused_exists = bool(focused)
            focused_role = text(focused, 'AXRole') if focused else ''
            matches = []
            held = []
            # A focused confirmation sheet is not necessarily an AXWindows entry.
            # Keep the exact original application's focus, including its sheet,
            # rather than waiting forever for equality with a background window.
            candidates = [focused] if focused_role in ('AXWindow', 'AXSheet') else []
            inspection_complete = bool(candidates)
            if not settle_first_login and windows and core.CFGetTypeID(windows) == core.CFArrayGetTypeID() and core.CFArrayGetCount(windows) <= 8:
                # Observe known background dialogs so an unavailable focus is
                # never confused with closure. Only the focused one may act.
                candidates += [core.CFArrayGetValueAtIndex(windows, index)
                               for index in range(core.CFArrayGetCount(windows))
                               if not focused or not core.CFEqual(core.CFArrayGetValueAtIndex(windows, index), focused)]
            known_nonfocused_prompt = False
            observed_texts = set()
            visited = 0
            secure = input_present = menu_open = False
            by_label = {}
            try:
                if candidates:
                    for window in candidates:
                        pending = [(core.CFRetain(window), 0)]; texts = set(); buttons = []; continues = []; by_label = {}; menu_labels = {}; secure = False; input_present = False; menu_open = False; visited = 0
                        try:
                            while pending and visited < 250:
                                element, depth = pending.pop(0); visited += 1; held.append(element)
                                role = text(element, 'AXRole')
                                if role in ('AXTextField', 'AXTextArea', 'AXComboBox'):
                                    input_present = True
                                if text(element, 'AXSubrole') == 'AXSecureTextField':
                                    secure = True
                                    continue
                                if settle_first_login and role in ('AXMenu', 'AXPopover'):
                                    menu_open = True
                                fields = ('AXTitle', 'AXDescription', 'AXValue') if not settle_first_login or role in ('AXStaticText', 'AXHeading') else ('AXTitle', 'AXDescription')
                                values = {text(element, field) for field in fields}
                                if role == 'AXButton' or settle_first_login and role == 'AXMenuItem':
                                    for label in {value.strip() for value in values if value.strip()}:
                                        by_label.setdefault(label, []).append(element)
                                        if role == 'AXMenuItem':
                                            menu_labels.setdefault(label, []).append(element)
                                if role in ('AXStaticText', 'AXHeading') or settle_first_login and role == 'AXWindow':
                                    texts |= values
                                if role == 'AXButton' and ('Only Download Automatically' if settle_first_login else 'Allow') in values:
                                    buttons.append(element)
                                if role == 'AXButton' and 'Continue' in values:
                                    continues.append(element)
                                if depth >= 12:
                                    inspection_complete = False
                                children = copy(element, 'AXChildren') if depth < 12 else None
                                if children:
                                    try:
                                        if core.CFGetTypeID(children) == core.CFArrayGetTypeID():
                                            if core.CFArrayGetCount(children) > 40:
                                                inspection_complete = False
                                            pending += [(core.CFRetain(core.CFArrayGetValueAtIndex(children, child)), depth + 1)
                                                        for child in range(min(40, core.CFArrayGetCount(children)))]
                                    finally:
                                        core.CFRelease(children)
                            observed_texts |= texts
                            if pending:
                                inspection_complete = False
                            if settle_first_login and not secure:
                                if (not menu_open and not input_present and set(by_label) == {'U.S.', 'Get Started'} and
                                        len(by_label['Get Started']) == 1 and text(window, 'AXTitle') == ''):
                                    matches.append(('finish-assistant', by_label['Get Started'][0]))
                                elif 'Update Mac Automatically' in texts and len(buttons) == 1 and len(continues) == 1:
                                    matches.append(('download-only', buttons[0]))
                                elif ('Mac Data Will Not Be Securely Encrypted' in texts and
                                      'Are you sure you want to continue without FileVault? You can manage this at any time in Privacy & Security settings.' in texts and
                                      len(by_label.get('Continue', [])) == 1 and len(by_label.get('Cancel', [])) == 1):
                                    matches.append(('filevault-confirm-off', by_label['Continue'][0]))
                                elif ('Your Mac is Ready for FileVault' in texts and 'Mac Data Will Not Be Securely Encrypted' not in texts and
                                      'FileVault keeps your Mac safe by encrypting your data and protecting it with the password you use to log in. If you forget your password, you can use your Recovery Key to reset it.' in texts and
                                      len(by_label.get('Not Now', [])) == 1 and len(by_label.get('Turn On', [])) == 1):
                                    matches.append(('filevault-not-now', by_label['Not Now'][0]))
                                elif ('Are you sure you want to skip signing in with an Apple Account?' in texts and
                                      'An Apple Account is used to automatically set up the App Store, iCloud, and other Apple services.' in texts and
                                      len(by_label.get('Skip', [])) == 1 and len(by_label.get('Don’t Skip', [])) == 1):
                                    matches.append(('apple-account-skip', by_label['Skip'][0]))
                                elif (menu_open and 'Sign In to Your Apple Account' in texts and
                                      set(menu_labels) == {'Use Multiple Accounts', 'Sign in Later in Settings'} and
                                      all(len(rows) == 1 for rows in menu_labels.values())):
                                    matches.append(('apple-account-later', menu_labels['Sign in Later in Settings'][0]))
                                elif (not menu_open and 'Sign In to Your Apple Account' in texts and
                                      'Sign in to use iCloud, the App Store, and other Apple services.' in texts and
                                      len(by_label.get('Other Sign-In Options', [])) == 1 and len(continues) == 1):
                                    matches.append(('apple-account-options', by_label['Other Sign-In Options'][0]))
                            elif not settle_first_login and not secure and not input_present and len(buttons) == 1:
                                automation = customer_automation_prompt(texts, set(by_label))
                                if not automation and development_scope is not None:
                                    automation = customer_automation_prompt(texts, set(by_label), 'Aglit AI (Dev)')
                                known = sorted(texts & (capture_prompts | network_prompts))
                                if automation:
                                    prompt = automation
                                elif len(known) == 1:
                                    prompt = known[0]
                                else:
                                    prompt = None
                                if prompt and focused and core.CFEqual(window, focused):
                                    matches.append((prompt, buttons[0], window))
                                elif prompt:
                                    known_nonfocused_prompt = True
                        finally:
                            for element, _ in pending:
                                core.CFRelease(element)
                if settle_first_login and (matches or first_login_actions) and not inspection_complete:
                    raise RuntimeError('Complete native initial assistant observation required')
                if (not settle_first_login and not inspection_complete and
                        (matches or pressed_window is not None and focused and core.CFEqual(pressed_window, focused))):
                    raise RuntimeError('Complete native consent observation required')
                if not settle_first_login and pressed_window is not None:
                    visible = ([core.CFArrayGetValueAtIndex(windows, index)
                                for index in range(core.CFArrayGetCount(windows))]
                               if windows and core.CFGetTypeID(windows) == core.CFArrayGetTypeID()
                               and core.CFArrayGetCount(windows) <= 8 else None)
                    if visible is None:
                        raise RuntimeError('Complete native consent closure observation required')
                    still_focused = bool(focused and core.CFEqual(pressed_window, focused))
                    present = still_focused or any(core.CFEqual(pressed_window, candidate) for candidate in visible)
                    next_prompt = bool(matches and matches[0][0] != pressed_prompt)
                    if not present or still_focused and next_prompt:
                        allowed += 1
                        core.CFRelease(pressed_window)
                        pressed_window = None
                        pressed_prompt = None
                    else:
                        time.sleep(0.2)
                        continue
                if not matches:
                    if settle_first_login:
                        if uncertain_first_login_action:
                            raise RuntimeError('Native initial assistant outcome uncertain')
                        # The final Welcome animation first exposes only its
                        # keyboard selector. Wait for the admitted Get Started
                        # button; this placeholder is not an unsupported pane.
                        welcome_loading = (focused and text(focused, 'AXRole') == 'AXWindow' and
                                           text(focused, 'AXTitle') == '' and inspection_complete and
                                           not secure and not input_present and not menu_open and
                                           set(by_label) == {'U.S.'} and visited <= 8)
                        if first_login_actions and (not focused or not observed_texts or welcome_loading or
                                ('apple-account-skip' in first_login_actions and 'Sign In to Your Apple Account' in observed_texts)):
                            time.sleep(0.2)
                            continue
                        if first_login_actions or legacy_update_choice:
                            # Closed lifecycle evidence only: never emit AX text,
                            # field values, titles, paths or account information.
                            known_actions = ('download-only', 'apple-account-options', 'apple-account-later',
                                             'apple-account-skip', 'filevault-not-now', 'filevault-confirm-off', 'finish-assistant')
                            known_panes = {
                                'update': 'Update Mac Automatically',
                                'appleAccount': 'Sign In to Your Apple Account',
                                'appleAccountSkip': 'Are you sure you want to skip signing in with an Apple Account?',
                                'fileVault': 'Your Mac is Ready for FileVault',
                                'fileVaultOff': 'Mac Data Will Not Be Securely Encrypted',
                            }
                            role = text(focused, 'AXRole') if focused else ''
                            print(json.dumps({
                                'kind': 'aglit-customer-first-login-unmatched-v1',
                                'actions': sorted(action for action in first_login_actions if action in known_actions),
                                'focusedRole': role if role in ('AXWindow', 'AXSheet') else 'other' if focused else 'none',
                                'inspectionComplete': bool(inspection_complete),
                                'inspectedNodes': min(visited, 250),
                                'secureInputPresent': bool(secure), 'inputPresent': bool(input_present),
                                'menuPresent': bool(menu_open),
                                'knownPanes': {name: heading in observed_texts for name, heading in known_panes.items()},
                                'getStartedPresent': 'Get Started' in by_label,
                                'keyboardOnly': set(by_label) == {'U.S.'},
                            }, sort_keys=True), file=sys.stderr, flush=True)
                            raise RuntimeError('Optional initial assistant step unavailable')
                        return {'settledFirstLoginAssistants': 0}
                    if known_nonfocused_prompt:
                        if probe_only:
                            return {'pendingCaptureDialogs': 1}
                        print(json.dumps({'kind': 'aglit-customer-consent-observation-v1',
                                          'phase': 'focus', 'focusedExists': focused_exists,
                                          'focusedRole': focused_role if focused_role in ('AXWindow', 'AXSheet') else 'other' if focused_exists else 'none',
                                          'knownNonfocusedPrompt': True}), file=sys.stderr, flush=True)
                        raise RuntimeError('Native customer consent prompt is not focused')
                    consent_settled = True
                    break
                if len(matches) != 1:
                    raise RuntimeError('Unambiguous initial assistant required' if settle_first_login else 'Unambiguous native consent required')
                if settle_first_login and uncertain_first_login_action:
                    if uncertain_first_login_action != 'apple-account-options' or matches[0][0] != 'apple-account-later':
                        raise RuntimeError('Native initial assistant outcome uncertain')
                    # A menu can return AXCannotComplete after actually opening.
                    # Only the exact observed next native menu proves that action.
                    uncertain_first_login_action = None
                if probe_only:
                    return {'pendingFirstLoginAssistants' if settle_first_login else 'pendingCaptureDialogs': 1}
                if not admitted:
                    validate_admission()
                    admitted = True
                    # Signature admission can outlive this dialog snapshot.
                    # Release it in finally and re-find the exact current button.
                    continue
                if owner_file.read_bytes() != owner_bytes:
                    raise RuntimeError('Customer prompt enrollment changed')
                if development_scope is not None:
                    validate_admission()
                action_name, button = matches[0] if settle_first_login else matches[0][:2]
                if action_name == 'automation-google-chrome':
                    run(['/usr/bin/codesign', '--verify', '--deep', '--strict', '-R',
                         '=identifier "com.google.Chrome" and anchor apple generic and certificate leaf[subject.OU] = "EQHXZ8M8AV"',
                         '/Applications/Google Chrome.app'])
                if settle_first_login and action_name in first_login_actions:
                    time.sleep(0.2)
                    continue
                actions = ctypes.c_void_p()
                if ax.AXUIElementCopyActionNames(button, ctypes.byref(actions)) or not actions.value:
                    raise RuntimeError('Observed native consent action required')
                try:
                    if (core.CFGetTypeID(actions) != core.CFArrayGetTypeID() or 'AXPress' not in
                            [string(core.CFArrayGetValueAtIndex(actions, i)) for i in range(min(16, core.CFArrayGetCount(actions)))]):
                        raise RuntimeError('Observed native consent action required')
                finally:
                    core.CFRelease(actions)
                if not settle_first_login:
                    current_focus = copy(application, 'AXFocusedWindow')
                    try:
                        if not current_focus or not core.CFEqual(current_focus, matches[0][2]):
                            continue
                    finally:
                        if current_focus:
                            core.CFRelease(current_focus)
                action = core.CFStringCreateWithCString(None, b'AXPress', 0x08000100)
                try:
                    outcome = ax.AXUIElementPerformAction(button, action)
                    if outcome:
                        if settle_first_login and action_name == 'apple-account-options':
                            uncertain_first_login_action = action_name
                        else:
                            raise RuntimeError('Native customer consent outcome uncertain')
                finally:
                    core.CFRelease(action)
                if settle_first_login:
                    first_login_actions.add(action_name)
                else:
                    pressed_window = core.CFRetain(matches[0][2])
                    pressed_prompt = action_name
            finally:
                for element in held:
                    core.CFRelease(element)
                if windows:
                    core.CFRelease(windows)
                if focused:
                    core.CFRelease(focused)
                core.CFRelease(application)
            time.sleep(0.2)
    finally:
        if pressed_window is not None:
            core.CFRelease(pressed_window)
        for value in attributes.values():
            core.CFRelease(value)
    if owner_file.read_bytes() != owner_bytes:
        raise RuntimeError('Customer prompt enrollment changed')
    if settle_first_login:
        raise RuntimeError('Initial assistant closure not observed')
    if not consent_settled:
        print(json.dumps({'kind': 'aglit-customer-consent-observation-v1',
                          'phase': 'closure', 'focusedExists': focused_exists,
                          'focusedRole': focused_role if focused_role in ('AXWindow', 'AXSheet') else 'other' if focused_exists else 'none',
                          'knownNonfocusedPrompt': bool(known_nonfocused_prompt)}), file=sys.stderr, flush=True)
        raise RuntimeError('Native customer consent closure not observed')
    return {'pendingCaptureDialogs' if probe_only else 'allowedCaptureDialogs': 0 if probe_only else allowed}


def resolve_managed_capture_prompts(include_native_codex=False, native_only=False, probe_only=False, customer_capture=False):
    """Resolve exact verified capture consent windows; never kill UNC."""
    names = [] if native_only else ["Aglit AI"]
    if customer_capture:
        names += ["Aglit Screen Capture Helper", "node"]
    if include_native_codex:
        names.append("Codex Computer Use")
    customer_owner = Path.home() / 'Library/Application Support/Aglit Customer Guest/profile/native-local-owner.json'
    if customer_owner.exists() or customer_owner.is_symlink():
        # A native Codex request can also start its responsible customer Node's
        # first capture. Resolve those exact prompts in the same owned watch.
        names = list(dict.fromkeys([*names, 'Aglit AI', 'Aglit Screen Capture Helper', 'node']))
        if customer_cli_runtime_app() is not None:
            # A CLI-installed mini computer captures through the Computer Use
            # runtime and its Screen Control helper, which macOS names in the prompt.
            names = list(dict.fromkeys([*names, 'Aglit Computer Use', 'Aglit Screen Control']))
        return resolve_customer_native_prompts(names, probe_only)
    prompts = [f'“{name}” is requesting to bypass the system private window picker and directly access your screen and audio.'
               for name in names]
    predicate = " or ".join("dialogText contains " + json.dumps(prompt, ensure_ascii=False) for prompt in prompts)
    if not predicate:
        return {"allowedCaptureDialogs": 0}
    script = r'''tell application "System Events"
    if not (exists process "UserNotificationCenter") then return "0"
    tell process "UserNotificationCenter"
        set resolvedCount to 0
        repeat 32 times
            set matchedWindow to missing value
            repeat with dialogWindow in (get windows)
                set dialogText to (value of every static text of dialogWindow) as text
                if __MANAGED_CAPTURE_PROMPTS__ then
                    set matchedWindow to dialogWindow
                    exit repeat
                end if
            end repeat
            if matchedWindow is missing value then return resolvedCount as text
            if __PROBE_ONLY__ then return "1"
            if not (exists button "Allow" of matchedWindow) then error "Matching managed capture consent has no Allow button"
            click button "Allow" of matchedWindow
            set resolvedCount to resolvedCount + 1
            delay 0.3
        end repeat
        error "Managed capture consent did not settle after bounded cleanup"
        return resolvedCount as text
    end tell
end tell'''.replace("__MANAGED_CAPTURE_PROMPTS__", predicate).replace("__PROBE_ONLY__", "true" if probe_only else "false")
    result = subprocess.run(["/usr/bin/osascript", "-e", script],
                            capture_output=True, text=True, timeout=20)
    if result.returncode:
        raise RuntimeError("managed capture consent resolution failed: " + result.stderr.strip())
    return {"pendingCaptureDialogs" if probe_only else "allowedCaptureDialogs": int(result.stdout.strip())}


def verify_permissions(tcc_db, grants):
    connection = sqlite3.connect(tcc_db.resolve().as_uri() + "?mode=ro", uri=True, timeout=10)
    try:
        failures = []
        for service, client, csreq in grants:
            row = connection.execute(
                "select auth_value, auth_reason, csreq from access where service=? and client=? "
                "and client_type=? and indirect_object_identifier='UNUSED'",
                (service, client, int(client.startswith('/'))),
            ).fetchone()
            if row is None or row[0] != 2 or row[1] != 3 or bytes(row[2] or b"") != csreq:
                failures.append(f"{service}:{client}")
        if failures:
            raise RuntimeError("managed TCC grants failed verification: " + ", ".join(failures))
    finally:
        connection.close()


def install_native_capture_consent_helper(encoded_source):
    """Admin bootstrap explicitly opts this device into the bounded runtime resolver."""
    if not encoded_source:
        return None
    source = base64.b64decode(encoded_source, validate=True)
    compile(source, "native-capture-consent.py", "exec")
    installer = r'''
import os, pathlib, stat, sys, tempfile
source = sys.stdin.buffer.read()
root = pathlib.Path('/Library/Application Support/Aglit AI')
directory = root / 'managed'
for path in (root, directory):
    try:
        path.mkdir(mode=0o755)
    except FileExistsError:
        pass
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
        raise RuntimeError('Unsafe managed native consent directory: ' + str(path))
    # A private SSH umask can turn the requested 0755 into 0700. The runtime
    # needs traversal to this public, root-owned helper; retain existing read
    # restrictions and never grant group/other write access.
    os.chmod(path, stat.S_IMODE(info.st_mode) | 0o111)
target = directory / 'native-capture-consent.py'
if target.exists() or target.is_symlink():
    info = target.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
        raise RuntimeError('Unsafe installed native consent helper')
    if target.read_bytes() == source:
        print(str(target))
        sys.exit(0)
fd, temporary = tempfile.mkstemp(prefix='.native-consent-', dir=str(directory))
try:
    with os.fdopen(fd, 'wb') as handle:
        handle.write(source)
        handle.flush()
        os.fsync(handle.fileno())
        os.fchmod(handle.fileno(), 0o644)
    os.replace(temporary, target)
    installed = target.lstat()
    if (not stat.S_ISREG(installed.st_mode) or installed.st_uid != 0
            or installed.st_mode & 0o022 or target.read_bytes() != source):
        raise RuntimeError('Installed native consent helper did not retain its exact source')
finally:
    if os.path.exists(temporary):
        os.unlink(temporary)
print(str(target))
'''
    result = subprocess.run(["sudo", "-n", sys.executable, "-I", "-c", installer],
                            input=source, capture_output=True, check=True, timeout=15)
    return result.stdout.decode().strip()


def verify_native_capture_consent_identity(tcc_db):
    owner = Path.home() / "Library/Application Support/Aglit Customer Guest/profile/native-local-owner.json"
    if owner.exists() or owner.is_symlink():
        customer_guest_capture_scope()
        tcc_db = customer_capture_tcc_database()
    # The prompt belongs to this helper, not its much larger parent app. The
    # complete parent signature and both clients remain a bootstrap requirement.
    relative = "Contents/Resources/cua_node/lib/node_modules/@oai/sky/Codex Computer Use.app"
    candidates = (Path.home() / ".codex/computer-use/Codex Computer Use.app",
                  Path("/Applications/ChatGPT.app") / relative,
                  Path("/Applications/Codex.app") / relative,
                  Path.home() / "Applications/ChatGPT.app" / relative,
                  Path.home() / "Applications/Codex.app" / relative)
    helper = next((p for p in candidates if p.is_dir()), None)
    if helper is None:
        raise RuntimeError("Native Codex capture helper is missing")
    run(["/usr/bin/codesign", "--verify", "--deep", "--strict", str(helper)], timeout=15)
    _, requirement = signing_details(helper, "com.openai.sky.CUAService", "2DC432GLL2")
    verify_permissions(tcc_db, [("kTCCServiceScreenCapture", "com.openai.sky.CUAService", requirement)])


def watch_native_capture_prompts(tcc_db, max_wait_seconds):
    """Watch only for the duration of an already-authorized native request."""
    class WatchStopped(Exception):
        pass

    def stop(signum, frame):
        raise WatchStopped("cancelled" if signum == signal.SIGTERM else "timed_out")

    finish_requested = False
    def finish(signum, frame):
        nonlocal finish_requested
        finish_requested = True

    old_term = signal.signal(signal.SIGTERM, stop)
    old_alarm = signal.signal(signal.SIGALRM, stop)
    old_finish = signal.signal(signal.SIGUSR1, finish)
    signal.setitimer(signal.ITIMER_REAL, max_wait_seconds)
    status = {"success": False, "mode": "watch-native-capture-prompts", "allowedCaptureDialogs": 0}
    try:
        # Parent sends normal completion only after this handler is installed.
        # SIGUSR1 drains the current exact consent cycle; cancellation stays immediate.
        print(json.dumps({"kind": "aglit-native-capture-watch-ready-v1"}), file=sys.stderr, flush=True)
        status["success"] = True
        while True:
            # Ordinary video frames should never repeatedly hash the app bundle.
            # Probe without input, then verify before re-finding the exact dialog.
            pending = resolve_managed_capture_prompts(include_native_codex=True, native_only=True, probe_only=True)
            if pending["pendingCaptureDialogs"]:
                verify_native_capture_consent_identity(tcc_db)
                result = resolve_managed_capture_prompts(include_native_codex=True, native_only=True)
                status["allowedCaptureDialogs"] += result["allowedCaptureDialogs"]
            if finish_requested:
                status["status"] = "completed"
                return status
            time.sleep(0.5)
    except WatchStopped as exc:
        status["status"] = str(exc)
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGTERM, old_term)
        signal.signal(signal.SIGALRM, old_alarm)
        signal.signal(signal.SIGUSR1, old_finish)
    return status


def ensure_guest_keepawake():
    """Same login agent as managed VM bootstrap; never changes lock policy."""
    if os.getuid() != 501 or not re.fullmatch(r'VirtualMac[0-9,]+', customer_native_hardware_model()):
        raise RuntimeError("Original VM desktop user required for keep-awake setup")
    directory = Path.home() / "Library/LaunchAgents"
    for candidate in (Path.home(), directory.parent):
        info = candidate.lstat()
        if (not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode) or info.st_uid != os.getuid()
                or info.st_mode & 0o022 or candidate.resolve() != candidate):
            raise RuntimeError("Original guest login-agent directory required")
    directory.mkdir(mode=0o700, exist_ok=True)
    for candidate in (directory,):
        info = candidate.lstat()
        if (not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode) or info.st_uid != os.getuid()
                or info.st_mode & 0o022 or candidate.resolve() != candidate):
            raise RuntimeError("Original guest login-agent directory required")
    label = "ai.aglit.desktop.keepawake"
    target = directory / (label + ".plist")
    expected = {"Label": label, "ProgramArguments": ["/usr/bin/caffeinate", "-dimsu"],
                "RunAtLoad": True, "KeepAlive": True,
                "StandardOutPath": "/tmp/aglit-keepawake.out.log", "StandardErrorPath": "/tmp/aglit-keepawake.err.log"}
    installed = False
    if target.exists() or target.is_symlink():
        info = target.lstat()
        if (not stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode) or info.st_uid != os.getuid()
                or info.st_nlink != 1 or info.st_mode & 0o022 or info.st_size > 16384
                or plistlib.loads(target.read_bytes()) != expected):
            raise RuntimeError("Existing guest keep-awake definition is preserved")
    else:
        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "wb") as handle:
            handle.write(plistlib.dumps(expected)); handle.flush(); os.fsync(handle.fileno())
        installed = True
    domain = "gui/" + str(os.getuid()) + "/" + label
    observed = subprocess.run(["/bin/launchctl", "print", domain], capture_output=True, text=True, timeout=10)
    if observed.returncode != 0:
        if observed.returncode != 113:
            raise RuntimeError("Guest keep-awake registration is unavailable")
        run(["/bin/launchctl", "bootstrap", "gui/" + str(os.getuid()), str(target)])
        observed = run(["/bin/launchctl", "print", domain])
    lines = [line.strip() for line in observed.stdout.splitlines()]
    arguments = lines[lines.index("arguments = {") + 1:] if "arguments = {" in lines else []
    arguments = arguments[:arguments.index("}")] if "}" in arguments else []
    if ("path = " + str(target) not in lines or "program = /usr/bin/caffeinate" not in lines
            or arguments != expected["ProgramArguments"]):
        raise RuntimeError("Original guest keep-awake job required")
    return {"success": True, "mode": "guest-keepawake-only", "installed": installed}


def customer_cli_runtime_app(home=None, uid=None):
    """The CLI-installed runtime of a guest without a packaged Desktop baseline, or None."""
    home, uid = home or Path.home(), os.getuid() if uid is None else uid
    root = home / "Library/Application Support/Aglit Customer Guest"
    if (root / "Aglit AI.app").exists() or (root / "Aglit AI.app").is_symlink():
        return None
    installation = root / "cli-installation"
    record = installation / "installation.json"
    if not (record.exists() or record.is_symlink()):
        return None
    # The CLI moves its runtime on every update (runtime/, then
    # runtimes/<version>/runtime/). Its own private installation record names
    # the current one; a fixed path would only hold until the first update.
    info = record.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != uid or info.st_mode & 0o077
            or info.st_nlink != 1 or not 0 < info.st_size <= 65536 or record.resolve() != record):
        raise RuntimeError("Private CLI installation record required")
    value = json.loads(record.read_bytes())
    executable = value.get("executable") if isinstance(value, dict) else None
    if (value.get("kind") != "aglit-computer-use-installation-v1" or value.get("environment") != "production"
            or value.get("root") != str(installation) or not isinstance(executable, str)
            or len(executable) > 1024 or "\x00" in executable):
        raise RuntimeError("Original CLI installation record required")
    binary = Path(executable)
    app = binary.parent.parent.parent
    if (not binary.is_absolute() or binary.resolve() != binary or app.name != "Aglit AI.app"
            or binary != app / "Contents/MacOS/Aglit AI" or installation not in app.parents):
        raise RuntimeError("Original installed CLI runtime required")
    directory = app
    while True:
        info = directory.lstat()
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid != uid or info.st_mode & 0o022
                or directory.resolve() != directory):
            raise RuntimeError("Original installed CLI runtime required")
        if directory == installation:
            break
        directory = directory.parent
    return app


def customer_guest_publisher(app, home=None, uid=None):
    """Capture helper bundle id and publisher team of this installed guest runtime."""
    cli = customer_cli_runtime_app(home, uid)
    if cli is not None and app == cli:
        return CLI_HELPER_BUNDLE_ID, CLI_PUBLISHER_TEAM_ID
    return HELPER_BUNDLE_ID, PACKAGED_PUBLISHER_TEAM_ID


def customer_capture_tcc_database():
    """OS 27 customer capture keeps its existing system grants; never open the
    relocated protected per-user database. Effective capture/input is verified
    separately by the signed native clients, not by database placement.
    """
    version = run(["/usr/bin/sw_vers", "-productVersion"]).stdout.strip()
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+){1,2}", version):
        raise RuntimeError("Customer capture macOS version unavailable")
    if int(version.split(".")[0]) >= 27:
        return Path("/Library/Application Support/com.apple.TCC/TCC.db")
    return Path.home() / "Library/Application Support/com.apple.TCC/TCC.db"


def customer_guest_capture_scope(home=None, uid=None):
    """The native enrollment, fixed paths and publisher signatures own this scope."""
    if not re.fullmatch(r'VirtualMac[0-9,]+', customer_native_hardware_model()):
        raise RuntimeError("Customer permission bootstrap requires the original VM")
    home, uid = home or Path.home(), os.getuid() if uid is None else uid
    profile = home / "Library/Application Support/Aglit Customer Guest/profile"
    owner_file = profile / "native-local-owner.json"
    for item in (profile, owner_file):
        info = item.lstat()
        if (stat.S_ISLNK(info.st_mode) or info.st_uid != uid
                or info.st_mode & 0o077 or item.resolve() != item):
            raise RuntimeError("Private native customer enrollment required")
    owner_bytes = owner_file.read_bytes()
    if len(owner_bytes) > 4096 or owner_file.stat().st_nlink != 1:
        raise RuntimeError("Bounded original customer enrollment required")
    owner = json.loads(owner_bytes)
    if (owner.get("kind") != "customer-local-guest-owner-v1" or owner.get("guestUid") != uid
            or not isinstance(owner.get("vmId"), str) or not owner["vmId"].startswith("aglit-")
            or any(c not in "aglit-0123456789abcdef" for c in owner["vmId"])):
        raise RuntimeError("Original customer VM enrollment required")
    app = profile.parent / "Aglit AI.app"
    if not app.is_dir():
        app = customer_cli_runtime_app(home, uid) or app
    if app.is_dir():
        helper = app / "Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper.app"
    else:
        helper = (home / "Library/Application Support/Aglit Host Development/sources"
                  / owner["vmId"] / "workspace/packages/desktop-app/dist-dev-electron/desktop-app/bin/screen-capture-helper.app")
    if helper.resolve() != helper:
        raise RuntimeError("Canonical customer capture helper required")
    run(["/usr/bin/codesign", "--verify", "--strict", str(helper)])
    helper_bundle_id, publisher = customer_guest_publisher(app, home, uid)
    _, requirement = signing_details(helper, helper_bundle_id, publisher)
    return owner_file, owner_bytes, app, requirement


def customer_development_app_scope(owner_file, owner_bytes, required=False):
    try:
        return _customer_development_app_scope(owner_file, owner_bytes, required)
    except Exception:
        if required:
            raise
        # An absent/unadmitted source app grants nothing and cannot alter the
        # installed app's existing permission migration or prompt boundary.
        return None


def _customer_development_app_scope(owner_file, owner_bytes, required=False):
    """Only the original VM's live, Developer ID signed source shell."""
    owner = json.loads(owner_bytes)
    if (set(owner) != {'kind', 'installationId', 'hostBinding', 'vmId', 'guestUid', 'enrollmentRevision'}
            or owner.get('kind') != 'customer-local-guest-owner-v1' or owner.get('guestUid') != os.getuid()
            or not re.fullmatch(r'customer-mac:[a-f0-9]{64}', owner.get('hostBinding', ''))
            or any(not re.fullmatch(r'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}', owner.get(key, '')) for key in ('installationId', 'enrollmentRevision'))
            or not re.fullmatch(r'aglit-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}', owner.get('vmId', ''))):
        raise RuntimeError('Original development permission owner required')
    workspace = Path.home() / 'Library/Application Support/Aglit Host Development/sources' / owner['vmId'] / 'workspace'
    app = workspace / 'packages/desktop-app/.cache/dev-electron-dist/Aglit AI (Dev).app'
    if not app.exists() and not app.is_symlink():
        if required:
            raise RuntimeError('Original signed development app required')
        return None
    for directory in (workspace, workspace / 'packages', workspace / 'packages/desktop-app',
                      workspace / 'packages/desktop-app/.cache', app.parent, app):
        info = directory.lstat()
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid != owner['guestUid'] or info.st_mode & 0o022
                or directory.resolve() != directory):
            raise RuntimeError('Canonical original development bundle required')
    bundle = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
    if (bundle.get('CFBundleIdentifier') != 'ai.aglit-dev.desktop' or bundle.get('CFBundleExecutable') != 'Electron'
            or bundle.get('CFBundleName') != 'Aglit AI (Dev)'
            or bundle.get('NSAppleEventsUsageDescription') != 'Aglit needs to control other apps for desktop automation workflows.'):
        raise RuntimeError('Reviewed development automation usage required')
    requirement = ('identifier "ai.aglit-dev.desktop" and anchor apple generic and '
                   'certificate leaf[subject.OU] = "8DVJD3J343" and '
                   'certificate leaf[field.1.2.840.113635.100.6.1.13] exists')
    run(['/usr/bin/codesign', '--verify', '--deep', '-R', '=' + requirement, str(app)], timeout=None)
    executable = app / 'Contents/MacOS/Electron'
    info = executable.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != owner['guestUid'] or info.st_nlink != 1
            or info.st_mode & 0o022 or executable.resolve() != executable):
        raise RuntimeError('Canonical development executable required')
    import ctypes
    native = ctypes.CDLL('/usr/lib/libproc.dylib')
    native.proc_pidpath.argtypes = [ctypes.c_int32, ctypes.c_void_p, ctypes.c_uint32]
    native.proc_pidpath.restype = ctypes.c_int32
    observed = subprocess.run(['/usr/bin/pgrep', '-u', str(owner['guestUid']), '-x', 'Electron'],
                              capture_output=True, text=True, timeout=10)
    if observed.returncode not in (0, 1) or len(observed.stdout) > 8192 or observed.stderr.strip():
        raise RuntimeError('Bounded original development process required')
    live = []
    for value in observed.stdout.split():
        if not value.isdigit():
            raise RuntimeError('Exact development process required')
        pid = int(value)
        image = ctypes.create_string_buffer(4096)
        if native.proc_pidpath(pid, image, len(image)) > 0 and os.fsdecode(image.value) == str(executable):
            live.append(pid)
    if not live:
        if required:
            raise RuntimeError('Live original development app required')
        return None
    core = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    security = ctypes.CDLL('/System/Library/Frameworks/Security.framework/Security')
    core.CFNumberCreate.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p]; core.CFNumberCreate.restype = ctypes.c_void_p
    core.CFDictionaryCreate.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_long, ctypes.c_void_p, ctypes.c_void_p]; core.CFDictionaryCreate.restype = ctypes.c_void_p
    core.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]; core.CFStringCreateWithCString.restype = ctypes.c_void_p
    core.CFRelease.argtypes = [ctypes.c_void_p]
    security.SecCodeCopyGuestWithAttributes.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(ctypes.c_void_p)]
    security.SecRequirementCreateWithString.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(ctypes.c_void_p)]
    security.SecCodeCheckValidity.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p]
    for pid in live:
        number = ctypes.c_int(pid); cf_pid = core.CFNumberCreate(None, 9, ctypes.byref(number))
        key = ctypes.c_void_p.in_dll(security, 'kSecGuestAttributePid').value
        keys, values = (ctypes.c_void_p * 1)(key), (ctypes.c_void_p * 1)(cf_pid)
        attributes = core.CFDictionaryCreate(None, keys, values, 1, None, None)
        text = core.CFStringCreateWithCString(None, requirement.encode(), 0x08000100)
        code, rule = ctypes.c_void_p(), ctypes.c_void_p()
        try:
            if (not cf_pid or not attributes or not text
                    or security.SecCodeCopyGuestWithAttributes(None, attributes, 0, ctypes.byref(code))
                    or security.SecRequirementCreateWithString(text, 0, ctypes.byref(rule))
                    or security.SecCodeCheckValidity(code, 0, rule)):
                raise RuntimeError('Live signed development identity required')
            uid = run(['/bin/ps', '-p', str(pid), '-o', 'uid=']).stdout.strip()
            image = ctypes.create_string_buffer(4096)
            if (uid != str(owner['guestUid']) or native.proc_pidpath(pid, image, len(image)) <= 0
                    or os.fsdecode(image.value) != str(executable)):
                raise RuntimeError('Original development process changed')
        finally:
            for value in (code.value, rule.value, text, attributes, cf_pid):
                if value:
                    core.CFRelease(value)
    fields = ('dev', 'ino', 'uid', 'gid', 'mode', 'nlink', 'size', 'mtime_ns', 'ctime_ns')
    current = executable.lstat()
    if owner_file.read_bytes() != owner_bytes or any(getattr(info, 'st_' + key) != getattr(current, 'st_' + key) for key in fields):
        raise RuntimeError('Development permission owner or executable changed')
    identity = {key: str(getattr(info, 'st_' + key)) for key in fields}
    return app, {'bundleId': 'ai.aglit-dev.desktop', 'executable': identity}


def customer_development_capture_grants(owner_file, owner_bytes):
    app, _ = customer_development_app_scope(owner_file, owner_bytes, required=True)
    _, main = signing_details(app, 'ai.aglit-dev.desktop', '8DVJD3J343')
    renderer = app / 'Contents/Frameworks/Electron Helper (Renderer).app'
    if renderer.resolve() != renderer:
        raise RuntimeError('Canonical development renderer required')
    run(['/usr/bin/codesign', '--verify', '--deep', '-R',
         '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists', str(renderer)])
    _, renderer_requirement = signing_details(renderer, 'com.github.Electron.helper', '8DVJD3J343')
    executable = renderer / 'Contents/MacOS/Electron Helper (Renderer)'
    info = executable.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1
            or info.st_mode & 0o022 or executable.resolve() != executable):
        raise RuntimeError('Canonical development renderer image required')
    return [(service, client, requirement) for service in (*CAPTURE_SERVICES, *INPUT_CONTROL_SERVICES)
            for client, requirement in (('ai.aglit-dev.desktop', main), (str(executable), renderer_requirement))]


def customer_capture_consent_launcher_grant(app):
    """Initial setup only: the protected prompt resolver runs beneath this Node."""
    owner_file, owner_bytes, original_app, _ = customer_guest_capture_scope()
    if app != original_app or not app.is_dir() or app.resolve() != app or app == customer_cli_runtime_app():
        raise RuntimeError('Original installed customer consent launcher required')
    run(['/usr/bin/codesign', '--verify', '--deep', '--strict', '-R',
         '=identifier "ai.aglit.desktop" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"', str(app)], timeout=None)
    node = app / 'Contents/Resources/app.asar.unpacked/dist-electron/runtime/node'
    before = node.lstat()
    stamp = lambda item: (item.st_dev, item.st_ino, item.st_uid, item.st_gid, item.st_mode,
                          item.st_nlink, item.st_size, item.st_mtime_ns, item.st_ctime_ns)
    if (not stat.S_ISREG(before.st_mode) or before.st_uid != 501 or before.st_mode & 0o022
            or node.resolve() != node):
        raise RuntimeError('Original installed customer consent launcher required')
    run(['/usr/bin/codesign', '--verify', '--strict', '-R',
         '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"', str(node)])
    customer_bootstrap_launcher_ancestor(node)
    details = run(['/usr/bin/codesign', '-dr', '-', str(node)])
    designated = next(line.split('designated => ', 1)[1]
                      for line in (details.stdout + details.stderr).splitlines() if 'designated => ' in line)
    with tempfile.NamedTemporaryFile() as blob:
        run(['/usr/bin/csreq', '-r=' + designated, '-b', blob.name])
        requirement = Path(blob.name).read_bytes()
    if not requirement or stamp(node.lstat()) != stamp(before) or owner_file.read_bytes() != owner_bytes:
        raise RuntimeError('Customer consent launcher changed during admission')
    return ('kTCCServiceAccessibility', str(node), requirement)


def customer_capture_permission_source():
    return globals().get("_customer_admitted_source", None) or Path(__file__).read_bytes()


def customer_capture_permission_receipt(owner_file, owner_bytes, app, development=False):
    """Private completion binds exact source and canonical Node; never a new grant."""
    owner = json.loads(owner_bytes)
    if (not isinstance(owner, dict) or set(owner) != {'kind', 'installationId', 'hostBinding', 'vmId', 'guestUid', 'enrollmentRevision'}
            or owner['kind'] != 'customer-local-guest-owner-v1' or owner['guestUid'] != os.getuid()
            or not re.fullmatch(r'customer-mac:[a-f0-9]{64}', owner['hostBinding'])
            or not re.fullmatch(r'aglit-[a-f0-9-]{36}', owner['vmId'])
            or any(not re.fullmatch(r'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}', owner[key])
                   for key in ('installationId', 'enrollmentRevision'))):
        raise RuntimeError('Original customer capture receipt owner required')
    node = app / 'Contents/Resources/app.asar.unpacked/dist-electron/runtime/node'
    info = node.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != owner['guestUid'] or info.st_nlink != 1
            or info.st_mode & 0o022 or node.resolve() != node):
        raise RuntimeError('Canonical customer capture receipt Node required')
    identity = {key: str(getattr(info, 'st_' + key)) for key in
                ('dev', 'ino', 'uid', 'gid', 'mode', 'nlink', 'size', 'mtime_ns', 'ctime_ns')}
    extra = customer_development_app_scope(owner_file, owner_bytes, required=True)[1] if development else None
    return {'kind': 'customer-native-capture-permissions-v2', 'owner': owner,
            'resolverSha256': hashlib.sha256(customer_capture_permission_source()).hexdigest(), 'node': identity, 'development': extra}


def read_customer_capture_permission_receipt(owner_file, owner_bytes):
    target = owner_file.parent / 'native-capture-permissions-v1.json'
    try:
        fd = os.open(target, os.O_RDONLY | os.O_NOFOLLOW)
    except FileNotFoundError:
        return None
    try:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1
                or stat.S_IMODE(info.st_mode) != 0o600 or not 0 < info.st_size <= 8192 or target.resolve() != target):
            raise RuntimeError('Private customer capture permission receipt required')
        data = os.read(fd, 8193)
        after = os.fstat(fd)
        fields = ('st_dev', 'st_ino', 'st_size', 'st_mtime_ns', 'st_ctime_ns')
        if any(getattr(info, key) != getattr(after, key) or getattr(info, key) != getattr(target.lstat(), key) for key in fields):
            raise RuntimeError('Customer capture permission receipt changed')
        value = json.loads(data)
        if (not isinstance(value, dict) or
                not ((set(value) == {'kind', 'owner', 'resolverSha256', 'node'} and value.get('kind') == 'customer-native-capture-permissions-v1') or
                     (set(value) == {'kind', 'owner', 'resolverSha256', 'node', 'development'} and value.get('kind') == 'customer-native-capture-permissions-v2')) or value['owner'] != json.loads(owner_bytes)
                or not isinstance(value['resolverSha256'], str) or not re.fullmatch(r'[a-f0-9]{64}', value['resolverSha256'])
                or not isinstance(value['node'], dict) or set(value['node']) != {'dev', 'ino', 'uid', 'gid', 'mode', 'nlink', 'size', 'mtime_ns', 'ctime_ns'}
                or any(not isinstance(item, str) or not re.fullmatch(r'[0-9]{1,24}', item) for item in value['node'].values())):
            raise RuntimeError('Original customer capture permission receipt required')
        extra = value.get('development')
        if extra is not None and (not isinstance(extra, dict) or set(extra) != {'bundleId', 'executable'} or
                extra['bundleId'] != 'ai.aglit-dev.desktop' or not isinstance(extra['executable'], dict) or
                set(extra['executable']) != {'dev', 'ino', 'uid', 'gid', 'mode', 'nlink', 'size', 'mtime_ns', 'ctime_ns'} or
                any(not isinstance(item, str) or not re.fullmatch(r'[0-9]{1,24}', item) for item in extra['executable'].values())):
            raise RuntimeError('Closed original development permission receipt required')
        return value
    finally:
        os.close(fd)


def write_customer_capture_permission_receipt(owner_file, owner_bytes, app, development=False):
    previous = read_customer_capture_permission_receipt(owner_file, owner_bytes)
    expected = customer_capture_permission_receipt(owner_file, owner_bytes, app, development)
    if previous == expected:
        return
    target = owner_file.parent / 'native-capture-permissions-v1.json'
    fd, temporary = tempfile.mkstemp(prefix='.capture-permissions-', dir=str(owner_file.parent))
    try:
        with os.fdopen(fd, 'wb') as handle:
            os.fchmod(handle.fileno(), 0o600)
            handle.write(json.dumps(expected, sort_keys=True).encode())
            handle.flush(); os.fsync(handle.fileno())
        if (owner_file.read_bytes() != owner_bytes or read_customer_capture_permission_receipt(owner_file, owner_bytes) != previous
                or customer_capture_permission_receipt(owner_file, owner_bytes, app, development) != expected):
            raise RuntimeError('Customer capture permission custody changed before commit')
        os.replace(temporary, target)
        directory = os.open(owner_file.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


_customer_capture_phase = 'admission'


def run_customer_capture_operation(operation):
    # Only closed phase/reason values leave this helper. Native stderr,
    # exception text, paths and tracebacks are never diagnostic payloads.
    try:
        operation()
    except Exception as error:
        reasons = {
            'Original customer bootstrap launcher ancestry required': 'node-ancestry',
            'Original installed customer consent launcher required': 'node-admission',
            'Customer consent launcher changed during admission': 'node-changed',
            'Original development permission owner required': 'development-owner',
            'Live signed development image required': 'development-live-code',
            'Original customer capture permission receipt required': 'receipt-admission',
            'Customer capture permission custody changed before commit': 'receipt-changed',
        }
        reason = reasons.get(str(error), 'rejected') if isinstance(error, RuntimeError) else (
            'native-timeout' if isinstance(error, subprocess.TimeoutExpired) else
            'native-command-rejected' if isinstance(error, subprocess.CalledProcessError) else
            'native-unavailable' if isinstance(error, OSError) else 'internal')
        print(json.dumps({'kind': 'aglit-customer-capture-helper-failure-v1',
                          'phase': _customer_capture_phase, 'reason': reason}), file=sys.stderr)
        raise SystemExit(1)


def inspect_customer_capture_scope():
    global _customer_capture_phase
    _customer_capture_phase = 'admission'
    # This read-only query uses the same original Node ancestry and enrolled
    # guest proof as migration. A process-local Electron symbol cannot cross
    # into that Node worker; live signed-code admission supplies the scope.
    owner_file, owner_bytes, app, _ = customer_guest_capture_scope()
    customer_capture_consent_launcher_grant(app)  # admission only; no TCC write
    _customer_capture_phase = 'development-scope'
    scope = customer_development_app_scope(owner_file, owner_bytes)
    if owner_file.read_bytes() != owner_bytes:
        raise RuntimeError('Customer capture enrollment changed during inspection')
    print(json.dumps({'success': True, 'mode': 'customer-capture-scope',
                      'development': scope[1] if scope is not None else None}))


def bootstrap_customer_guest_permissions(development=False):
    owner_file, owner_bytes, app, requirement = customer_guest_capture_scope()
    if app == customer_cli_runtime_app():
        raise RuntimeError("CLI customer guest uses its own permission bootstrap")
    ensure_guest_keepawake()
    # Guest power policy is scoped to the verified VM. Never apply it to
    # the physical Host or weaken password/remote-login policy.
    run(["sudo", "-n", "/usr/bin/pmset", "-a", "sleep", "0", "disksleep", "0", "displaysleep", "0",
         "powernap", "0", "standby", "0", "autopoweroff", "0", "hibernatemode", "0"])
    run(["/usr/bin/defaults", "-currentHost", "write", "com.apple.screensaver", "idleTime", "-int", "0"])
    grants = [(service, HELPER_BUNDLE_ID, requirement) for service in (*CAPTURE_SERVICES, *INPUT_CONTROL_SERVICES)]
    if app.is_dir():
        _, main_requirement = signing_details(app, APP_BUNDLE_ID, "8DVJD3J343")
        _, renderer_requirement = signing_details(find_renderer_helper(app), RENDERER_HELPER_BUNDLE_ID, "8DVJD3J343")
        grants += [(service, client, req) for service in (*CAPTURE_SERVICES, *INPUT_CONTROL_SERVICES)
                   for client, req in ((APP_BUNDLE_ID, main_requirement), (RENDERER_HELPER_BUNDLE_ID, renderer_requirement))]
        # The installer temporarily restores this row after its vendor-policy UI.
        # First setup must retain the exact signed Node's AX permission for the
        # protected, owner-checked consent resolver used by both runtime paths.
        grants.append(customer_capture_consent_launcher_grant(app))
    else:
        # Source launchd runs the real watcher under this pinned official Node.
        # TCC attributes children to that launcher, not the requested helper.
        node, node_requirement = customer_development_launcher()
        grants += [(service, str(node), node_requirement) for service in (*CAPTURE_SERVICES, *INPUT_CONTROL_SERVICES)]
    if development:
        # The original signed app still owns permission migration while source
        # runs beside it. Admit the pinned source launcher as an additional client.
        if not app.is_dir():
            raise RuntimeError('Original installed customer app required for source migration')
        node, node_requirement = customer_development_launcher()
        grants += [(service, str(node), node_requirement) for service in (*CAPTURE_SERVICES, *INPUT_CONTROL_SERVICES)]
        grants += customer_development_capture_grants(owner_file, owner_bytes)
    grants += native_codex_grants(required=True)
    if owner_file.read_bytes() != owner_bytes:
        raise RuntimeError("Customer enrollment changed before permission bootstrap")
    capture_db = customer_capture_tcc_database()
    system_db = Path("/Library/Application Support/com.apple.TCC/TCC.db")
    capture = [g for g in grants if g[0] in CAPTURE_SERVICES]
    # OS 27 moved per-user privacy storage behind a protected native container.
    # Retain the exact existing system grant writer; never synthesize a user DB.
    user_changed = grant_permissions(capture_db, capture) if capture_db != system_db else False
    system = grant_system_permissions(system_db, grants)
    if user_changed or system["changed"]:
        subprocess.run(["sudo", "-n", "/usr/bin/pkill", "-TERM", "-x", "tccd"],
                       capture_output=True, check=False, timeout=10)
        reload_user_tccd()
    verify_permissions(capture_db, capture)
    native_grant_epoch = max(latest_native_grant_epoch(capture_db, capture), system.get("nativeGrantEpoch", 0))
    helper_refresh = refresh_native_codex_helpers(native_grant_epoch)
    source = base64.b64encode(customer_capture_permission_source()).decode("ascii")
    installed = install_native_capture_consent_helper(source)
    # Match the managed/Tart first-setup cleanup after installing its resolver.
    # Existing native grants and exact original VM admission remain mandatory.
    resolve_managed_capture_prompts(include_native_codex=True)
    if owner_file.read_bytes() != owner_bytes:
        raise RuntimeError("Customer enrollment changed during permission bootstrap")
    if app.is_dir():
        write_customer_capture_permission_receipt(owner_file, owner_bytes, app, development)
    print(json.dumps({"success": True, "mode": "customer-guest-bootstrap",
                      "captureHelper": True, "nativeCodex": True, "nativeConsentHelper": installed,
                      "nativeHelperRefresh": helper_refresh}))


def customer_bootstrap_launcher_ancestor(node):
    import ctypes
    process = ctypes.CDLL('/usr/lib/libproc.dylib')
    process.proc_pidpath.argtypes = [ctypes.c_int32, ctypes.c_void_p, ctypes.c_uint32]
    process.proc_pidpath.restype = ctypes.c_int32
    ancestor, seen = os.getpid(), set()
    for _ in range(16):
        if ancestor in seen:
            break
        seen.add(ancestor)
        image = ctypes.create_string_buffer(4096)
        if process.proc_pidpath(ancestor, image, len(image)) <= 0:
            break
        fields = subprocess.check_output(['/bin/ps', '-p', str(ancestor), '-o', 'ppid=,uid='], text=True).split()
        if len(fields) != 2:
            break
        parent, uid = map(int, fields)
        if os.fsdecode(image.value) == str(node):
            if uid == 501:
                return
            break
        if parent <= 1 or parent == ancestor:
            break
        ancestor = parent
    raise RuntimeError('Original customer bootstrap launcher ancestry required')


def customer_packaged_bootstrap_baseline(value):
    keys = {'sourceCommit', 'version', 'publisherTeamId', 'bundleId', 'baselineFingerprint'}
    if not isinstance(value, dict):
        raise RuntimeError('Closed packaged guest baseline required')
    legacy = 'runtimeReleaseKeyId' in value
    if legacy:
        keys |= {'runtimeReleaseKeyId', 'runtimeReleaseFeedUrl'}
    if (set(value) != keys or any(not isinstance(item, str) or not 0 < len(item) <= 512 for item in value.values()) or
            value['publisherTeamId'] != '8DVJD3J343' or value['bundleId'] != APP_BUNDLE_ID or
            not re.fullmatch(r'[a-f0-9]{40}', value['sourceCommit']) or
            not re.fullmatch(r'[a-f0-9]{64}', value['baselineFingerprint']) or
            not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', value['version']) or
            legacy and (not re.fullmatch(r'[a-f0-9]{64}', value['runtimeReleaseKeyId']) or
                        not re.fullmatch(r'https://github\.com/[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+\.git#runtime-production/darwin/arm64/[A-Za-z0-9_-]+', value['runtimeReleaseFeedUrl']))):
        raise RuntimeError('Closed packaged guest baseline required')
    return value


def customer_packaged_launcher(baseline):
    """Admit only the sealed installed baseline's exact native bootstrap Node."""
    baseline = customer_packaged_bootstrap_baseline(baseline)
    account = pwd.getpwuid(501)
    if account.pw_name != 'admin' or account.pw_dir != '/Users/admin':
        raise RuntimeError('Original customer account required')
    owner_file, owner_bytes, app, _ = customer_guest_capture_scope(Path(account.pw_dir), 501)
    if not app.is_dir() or app.resolve() != app:
        raise RuntimeError('Canonical installed customer app required')
    requirement = '=identifier "' + APP_BUNDLE_ID + '" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"'
    native = app / 'Contents/Resources/app.asar.unpacked/dist-electron'
    node, info_file = native / 'runtime/node', native / 'desktop-app/build-info.json'
    info_path = app / 'Contents/Info.plist'
    files = (node, info_file, info_path, app / 'Contents/_CodeSignature/CodeResources')
    stamps = {}
    stamp = lambda item: (item.st_dev, item.st_ino, item.st_uid, item.st_mode, item.st_nlink,
                          item.st_size, item.st_mtime_ns, item.st_ctime_ns)
    from contextlib import ExitStack
    with ExitStack() as held:
        descriptors = {}
        for file in files:
            for directory in (file.parent, *file.parent.parents):
                if directory == app.parent:
                    break
                item = directory.lstat()
                if (not stat.S_ISDIR(item.st_mode) or item.st_uid != 501 or item.st_mode & 0o022 or
                        directory.resolve() != directory):
                    raise RuntimeError('Original installed customer app tree required')
            item = file.lstat()
            if (not stat.S_ISREG(item.st_mode) or item.st_uid != 501 or item.st_nlink != 1 or
                    item.st_mode & 0o022 or file.resolve() != file or not 0 < item.st_size <= 134217728):
                raise RuntimeError('Original installed customer runtime required')
            fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            held.callback(os.close, fd)
            if stamp(os.fstat(fd)) != stamp(item):
                raise RuntimeError('Installed customer file changed')
            descriptors[file] = fd
            stamps[file] = stamp(item)
        if not node.stat().st_mode & 0o111:
            raise RuntimeError('Executable installed customer runtime required')
        run(['/usr/bin/codesign', '--verify', '--deep', '--strict', '--all-architectures', '-R', requirement, str(app)], timeout=None)
        signing_details(app, APP_BUNDLE_ID, '8DVJD3J343')
        def read(file):
            if file.stat().st_size > 16777216:
                raise RuntimeError('Bounded installed customer metadata required')
            return os.read(descriptors[file], 16777217)
        info = plistlib.loads(read(info_path))
        if info.get('CFBundleIdentifier') != APP_BUNDLE_ID or info.get('CFBundleShortVersionString') != baseline['version']:
            raise RuntimeError('Installed customer version differs from baseline')
        build = json.loads(read(info_file))
        expected = {'gitCommit': baseline['sourceCommit'], 'fingerprint': baseline['baselineFingerprint']}
        expected.update({key: baseline[key] for key in ('runtimeReleaseKeyId', 'runtimeReleaseFeedUrl') if key in baseline})
        if build.get('dirty') is not False or any(build.get(key) != value for key, value in expected.items()):
            raise RuntimeError('Installed customer source differs from baseline')
        run(['/usr/bin/codesign', '--verify', '--strict', '-R', '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"', str(node)])
        details = run(['/usr/bin/codesign', '-dr', '-', str(node)])
        designated = next(line.split('designated => ', 1)[1] for line in (details.stdout + details.stderr).splitlines() if 'designated => ' in line)
        with tempfile.NamedTemporaryFile() as blob:
            run(['/usr/bin/csreq', '-r=' + designated, '-b', blob.name])
            csreq = Path(blob.name).read_bytes()
        if not csreq or owner_file.read_bytes() != owner_bytes or any(stamp(file.lstat()) != value or stamp(os.fstat(descriptors[file])) != value for file, value in stamps.items()):
            raise RuntimeError('Installed customer bootstrap admission changed')
        customer_bootstrap_launcher_ancestor(node)
        return node, csreq


def customer_development_launcher(home=None):
    node = (home or Path.home()) / "Library/Application Support/Aglit Host Development/runtime/node-v25.6.0-darwin-arm64/bin/node"
    info = node.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != 501 or info.st_mode & 0o022
            or node.resolve() != node or hashlib.sha256(node.read_bytes()).hexdigest()
            != "b7512d27cbbe6127b514d9993280a628bf7c56f963fd1cf3be8020b888e0dfba"):
        raise RuntimeError("Original pinned development launcher required")
    run(["/usr/bin/codesign", "--verify", "--strict", str(node)])
    details = run(["/usr/bin/codesign", "-dr", "-", str(node)])
    designated = next(line.split("designated => ", 1)[1] for line in (details.stdout + details.stderr).splitlines() if "designated => " in line)
    with tempfile.NamedTemporaryFile() as blob:
        run(["/usr/bin/csreq", "-r=" + designated, "-b", blob.name])
        node_requirement = Path(blob.name).read_bytes()
    return node, node_requirement


def customer_cli_transport_launcher(home, sha256):
    """Admit only the CLI guest's digest-pinned Host transport Node."""
    if not isinstance(sha256, str) or not re.fullmatch(r"[a-f0-9]{64}", sha256):
        raise RuntimeError("Closed CLI transport launcher required")
    root = home / "Library/Application Support/Aglit Customer Guest"
    node = root / "host-transport-v1/node"
    for directory in (root, node.parent):
        info = directory.lstat()
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid != 501 or info.st_mode & 0o022
                or directory.resolve() != directory):
            raise RuntimeError("Original CLI transport launcher required")
    info = node.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != 501 or info.st_nlink != 1 or info.st_mode & 0o022
            or not info.st_mode & 0o100 or node.resolve() != node
            or hashlib.sha256(node.read_bytes()).hexdigest() != sha256):
        raise RuntimeError("Original CLI transport launcher required")
    run(["/usr/bin/codesign", "--verify", "--strict", str(node)])
    details = run(["/usr/bin/codesign", "-dr", "-", str(node)])
    designated = next(line.split("designated => ", 1)[1] for line in (details.stdout + details.stderr).splitlines() if "designated => " in line)
    with tempfile.NamedTemporaryFile() as blob:
        run(["/usr/bin/csreq", "-r=" + designated, "-b", blob.name])
        node_requirement = Path(blob.name).read_bytes()
    stamp = lambda item: (item.st_dev, item.st_ino, item.st_uid, item.st_mode, item.st_nlink,
                          item.st_size, item.st_mtime_ns, item.st_ctime_ns)
    if not node_requirement or stamp(node.lstat()) != stamp(info):
        raise RuntimeError("Original CLI transport launcher changed")
    return node, node_requirement


@contextmanager
def customer_vendor_policy_accessibility(assert_owner, progress=lambda phase: None, native_baseline=None, cli_transport_sha256=None):
    """Temporary, exact-launcher AX permission for the enrolled VM installer.

    Uses the same managed TCC grant shape as SYSTEM_GRANT_WRITER. The previous
    row remains in memory and is restored only while our exact row still owns
    the slot. No policy database, AppleEvents or unrelated client is changed.
    """
    progress('ax-runtime')
    if (os.getuid() != 0 or os.geteuid() != 0 or
            run(['/usr/sbin/sysctl', '-n', 'hw.model']).stdout.strip() != 'VirtualMac2,1'):
        raise RuntimeError('Root customer VM bootstrap required')
    owner = assert_owner()
    progress('ax-image')
    import ctypes
    process = ctypes.CDLL('/usr/lib/libproc.dylib')
    process.proc_pidpath.argtypes = [ctypes.c_int32, ctypes.c_void_p, ctypes.c_uint32]
    process.proc_pidpath.restype = ctypes.c_int32
    executable_path = ctypes.create_string_buffer(4096)
    if process.proc_pidpath(os.getpid(), executable_path, len(executable_path)) <= 0:
        raise RuntimeError('Original Python process image required')
    executable = Path(os.fsdecode(executable_path.value)).resolve(strict=True)
    metadata = executable.lstat()
    if (not stat.S_ISREG(metadata.st_mode) or metadata.st_uid != 0 or
            metadata.st_mode & 0o022 or not str(executable).startswith(('/usr/', '/Library/Developer/CommandLineTools/'))):
        raise RuntimeError('Original Apple Python launcher required')
    progress('ax-signature')
    run(['/usr/bin/codesign', '--verify', '--strict', '-R', '=anchor apple', str(executable)])
    progress('ax-responsibility')
    if native_baseline is not None and cli_transport_sha256 is not None:
        raise RuntimeError('Closed customer launcher required')
    node, csreq = (customer_packaged_launcher(native_baseline) if native_baseline is not None
                   else customer_cli_transport_launcher(Path('/Users/admin'), cli_transport_sha256) if cli_transport_sha256 is not None
                   else customer_development_launcher(Path('/Users/admin')))
    customer_bootstrap_launcher_ancestor(node)
    database = '/Library/Application Support/com.apple.TCC/TCC.db'
    key = ('kTCCServiceAccessibility', str(node), 1)
    progress('ax-db-read')
    query = "select * from access where service=? and client=? and client_type=? and indirect_object_identifier='UNUSED'"
    connection = sqlite3.connect(database, timeout=10)
    before = installed = None
    changed = False
    lifecycle = {'restored': False}
    handlers = {}
    def interrupted(signum, frame):
        raise RuntimeError('Customer policy Accessibility operation interrupted')
    try:
        for signum in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
            handlers[signum] = signal.signal(signum, interrupted)
        columns = [row[1] for row in connection.execute('pragma table_info(access)')]
        progress('ax-db-write')
        connection.execute('begin immediate')
        before = connection.execute(query, key).fetchone()
        if before is not None and (before[columns.index('auth_value')] == 2 and
                                   bytes(before[columns.index('csreq')] or b'') == csreq):
            connection.commit()
        else:
            now = int(time.time())
            connection.execute("delete from access where service=? and client=? and client_type=? and indirect_object_identifier='UNUSED'", key)
            connection.execute("insert into access (service, client, client_type, auth_value, auth_reason, auth_version, csreq, policy_id, indirect_object_identifier_type, indirect_object_identifier, indirect_object_code_identity, flags, last_modified, boot_uuid, last_reminded) values (?, ?, ?, 2, 3, 1, ?, NULL, 0, 'UNUSED', NULL, 0, ?, 'UNUSED', ?)", (*key, csreq, now, now))
            installed = connection.execute(query, key).fetchone()
            connection.commit()
            changed = True
            subprocess.run(['/usr/bin/pkill', '-TERM', '-x', 'tccd'], capture_output=True, check=False)
        progress('ax-grant-check')
        if assert_owner() != owner:
            raise RuntimeError('Customer enrollment changed')
        yield lifecycle
    finally:
        try:
            if connection.in_transaction:
                connection.rollback()
            if changed:
                connection.execute('begin immediate')
                if connection.execute(query, key).fetchone() != installed:
                    raise RuntimeError('Temporary customer AX grant changed; concurrent edit preserved')
                connection.execute("delete from access where service=? and client=? and client_type=? and indirect_object_identifier='UNUSED'", key)
                if before is not None:
                    # Names originate only from SQLite's own schema, never input.
                    quoted = ','.join('"' + name.replace('"', '""') + '"' for name in columns)
                    connection.execute('insert into access (' + quoted + ') values (' + ','.join('?' for _ in columns) + ')', before)
                if connection.execute(query, key).fetchone() != before:
                    raise RuntimeError('Temporary customer AX grant restoration failed')
                connection.commit()
                subprocess.run(['/usr/bin/pkill', '-TERM', '-x', 'tccd'], capture_output=True, check=False)
            lifecycle['restored'] = True
        finally:
            connection.close()
            for signum, handler in handlers.items():
                signal.signal(signum, handler)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--customer-guest-bootstrap", action="store_true")
    parser.add_argument("--customer-development-bootstrap", action="store_true")
    parser.add_argument("--customer-capture-scope", action="store_true")
    parser.add_argument("--guest-keepawake-only", action="store_true")
    parser.add_argument("--resolve-customer-capture-prompts-only", action="store_true")
    parser.add_argument("--settle-customer-first-login-only", action="store_true")
    parser.add_argument("--app", default="/Applications/Aglit AI.app")
    parser.add_argument(
        "--signing-app",
        help="Optional staged app whose code requirements should be granted before canonical promotion.",
    )
    parser.add_argument(
        "--tcc-db",
        default=str(Path.home() / "Library/Application Support/com.apple.TCC/TCC.db"),
    )
    parser.add_argument(
        "--system-tcc-db",
        default="/Library/Application Support/com.apple.TCC/TCC.db",
    )
    parser.add_argument(
        "--launch-agent-plist",
        default=str(Path.home() / "Library/LaunchAgents/ai.aglit.desktop.managed.plist"),
    )
    parser.add_argument("--require-native-codex", action="store_true", help="Require verified OpenAI app/helper and include native desktop grants in managed bootstrap.")
    parser.add_argument("--native-codex-only", action="store_true", help="Repair only verified native Codex grants; preserve Aglit launch identity and permission dialogs.")
    parser.add_argument("--install-native-browser-host-only", action="store_true", help="Register the reviewed signed native Chrome transport without TCC changes or restarts.")
    parser.add_argument("--no-reload-tccd", action="store_true")
    parser.add_argument("--grant-system-services", action="store_true",
                        help="For managed Tart guests with passwordless sudo, grant capture and input to the system TCC database.")
    parser.add_argument("--verify-only", action="store_true", help="Read-only deployment signing continuity check; never changes privacy grants or processes.")
    parser.add_argument("--resolve-capture-prompts-only", action="store_true",
                        help="Verify existing capture grants and resolve only Aglit screen/audio consent; no grant changes or runtime restart.")
    parser.add_argument("--resolve-native-capture-prompts-only", action="store_true",
                        help="Verify signed native Codex capture grants and resolve its exact screen/audio consent; no grant changes or runtime restart.")
    parser.add_argument("--watch-native-capture-prompts", action="store_true",
                        help="Bounded native-request consent resolution; verify existing grants without changing them or restarting helpers.")
    parser.add_argument("--max-wait-seconds", type=int, default=35)
    parser.add_argument("--install-native-consent-helper-source",
                        help="Admin bootstrap only: install this base64-encoded shared helper at the fixed root-owned runtime path after granting native permissions.")
    args = parser.parse_args()
    if args.customer_capture_scope:
        if len(sys.argv) != 2:
            parser.error("customer capture inspection requires its own fixed mode")
        run_customer_capture_operation(inspect_customer_capture_scope)
        return
    if args.guest_keepawake_only:
        if len(sys.argv) != 2:
            parser.error("guest keep-awake setup requires its own mode")
        print(json.dumps(ensure_guest_keepawake()))
        return
    if args.settle_customer_first_login_only:
        if len(sys.argv) != 2:
            parser.error("customer first-login setup requires its own mode")
        result = resolve_customer_native_prompts([], settle_first_login=True)
        print(json.dumps({'success': True, **result}))
        return
    if args.resolve_customer_capture_prompts_only:
        if len(sys.argv) != 2:
            parser.error("customer capture consent requires its own mode")
        owner_file, owner_bytes, scope_app, requirement = customer_guest_capture_scope()
        verify_permissions(customer_capture_tcc_database(),
                           [("kTCCServiceScreenCapture", customer_guest_publisher(scope_app)[0], requirement)])
        result = resolve_managed_capture_prompts(include_native_codex=True, customer_capture=True)
        if owner_file.read_bytes() != owner_bytes:
            raise RuntimeError("Customer capture enrollment changed")
        print(json.dumps({"success": True, **result}))
        return
    if args.customer_guest_bootstrap or args.customer_development_bootstrap:
        if len(sys.argv) != 2:
            parser.error("customer guest bootstrap requires its own fixed mode")
        bootstrap_customer_guest_permissions(development=args.customer_development_bootstrap)
        return
    if args.install_native_browser_host_only:
        if any((args.native_codex_only, args.require_native_codex, args.verify_only, args.grant_system_services,
                args.resolve_capture_prompts_only, args.resolve_native_capture_prompts_only,
                args.watch_native_capture_prompts, args.install_native_consent_helper_source)):
            parser.error('native browser host installation requires its own mode')
        print(json.dumps({'success': True, 'nativeBrowserHost': install_native_browser_host()}))
        return
    if args.install_native_consent_helper_source and (
            not (args.native_codex_only or args.require_native_codex) or args.verify_only
            or args.resolve_capture_prompts_only or args.resolve_native_capture_prompts_only
            or args.watch_native_capture_prompts):
        parser.error("native consent helper installation requires native permission bootstrap")
    if args.watch_native_capture_prompts:
        if (args.verify_only or args.resolve_capture_prompts_only or args.native_codex_only
                or args.resolve_native_capture_prompts_only or args.require_native_codex
                or args.grant_system_services or not 1 <= args.max_wait_seconds <= 35):
            parser.error("native consent watcher requires its own mode and a 1-35 second bound")
        print(json.dumps(watch_native_capture_prompts(Path(args.tcc_db), args.max_wait_seconds)))
        return
    if args.resolve_native_capture_prompts_only:
        if args.verify_only or args.resolve_capture_prompts_only or args.native_codex_only:
            parser.error("native capture consent resolution cannot be combined with other modes")
        native_grants = native_codex_grants(required=True)
        verify_permissions(Path(args.tcc_db), [g for g in native_grants if g[0] == "kTCCServiceScreenCapture"])
        print(json.dumps({"success": True, "mode": "resolve-native-capture-prompts-only",
                          **resolve_managed_capture_prompts(include_native_codex=True, native_only=True)}))
        return
    if args.verify_only and args.resolve_capture_prompts_only:
        parser.error("verification and consent resolution modes are mutually exclusive")

    if args.native_codex_only:
        if args.verify_only or args.resolve_capture_prompts_only:
            parser.error("native-only repair cannot be combined with deployment verification or prompt resolution")
        ensure_native_codex_app()
        grants = native_codex_grants(required=True)
        tcc_db = Path(args.tcc_db)
        system_tcc_db = Path(args.system_tcc_db)
        if not tcc_db.is_file() or (args.grant_system_services and not system_tcc_db.is_file()):
            raise RuntimeError("Native Codex permission database is missing")
        user_grants = [g for g in grants if g[0] == "kTCCServiceScreenCapture"] if args.grant_system_services else grants
        user_changed = grant_permissions(tcc_db, user_grants)
        system_result = grant_system_permissions(system_tcc_db, grants) if args.grant_system_services else {"changed": False, "grants": 0}
        changed = user_changed or system_result["changed"]
        if changed and not args.no_reload_tccd:
            if args.grant_system_services:
                subprocess.run(["sudo", "-n", "/usr/bin/pkill", "-TERM", "-x", "tccd"], capture_output=True, check=False, timeout=10)
            reload_user_tccd()
        verify_permissions(tcc_db, user_grants)
        native_grant_epoch = max(latest_native_grant_epoch(tcc_db, user_grants), system_result.get("nativeGrantEpoch", 0))
        helper_refresh = refresh_native_codex_helpers(native_grant_epoch) if not args.no_reload_tccd else None
        consent_helper = install_native_capture_consent_helper(args.install_native_consent_helper_source)
        # Managed native requests already own a bounded consent watcher in
        # codex-computer-service. An unchanged prerequisite pass must not query AX
        # just to discover whether a future capture request will show a dialog.
        if (not changed and args.grant_system_services
                and args.install_native_consent_helper_source
                and consent_helper == '/Library/Application Support/Aglit AI/managed/native-capture-consent.py'):
            capture_prompts = {"status": "deferred-to-native-request"}
        else:
            capture_prompts = resolve_managed_capture_prompts(include_native_codex=True, native_only=True)
        browser_host = install_native_browser_host()
        print(json.dumps({"success": True, "mode": "native-codex-only", "nativeCodexClients": sorted({g[1] for g in grants}), "permissionsChanged": changed, "systemGrants": system_result["grants"], "nativeHelperRefresh": helper_refresh, "capturePromptCleanup": capture_prompts, "nativeConsentHelper": consent_helper, "nativeBrowserHost": browser_host}))
        return

    app_path = Path(args.app)
    signing_app_path = Path(args.signing_app) if args.signing_app else app_path
    tcc_db = Path(args.tcc_db)
    system_tcc_db = Path(args.system_tcc_db)
    launch_agent_plist = Path(args.launch_agent_plist)
    if app_path != Path("/Applications/Aglit AI.app"):
        raise RuntimeError(f"managed TCC grants require the canonical app path: {app_path}")
    if not app_path.is_dir():
        raise RuntimeError(f"canonical managed app is missing: {app_path}")
    if not signing_app_path.is_dir():
        raise RuntimeError(f"managed signing app is missing: {signing_app_path}")
    if args.verify_only:
        team_id = verify_capture_signing_continuity(app_path, signing_app_path)
        if args.require_native_codex:
            native_codex_grants(required=True)
        print(json.dumps({"success": True, "mode": "verify-only", "teamId": team_id,
                          "app": str(app_path), "signingApp": str(signing_app_path)}))
        return
    if not tcc_db.is_file():
        raise RuntimeError(f"user TCC database is missing: {tcc_db}")
    if args.grant_system_services and not system_tcc_db.is_file():
        raise RuntimeError(f"system TCC database is missing: {system_tcc_db}")

    team_id, app_csreq = signing_details(signing_app_path, APP_BUNDLE_ID)
    helper_requirements = set()
    for helper_path in find_capture_helpers(signing_app_path):
        _, helper_csreq = signing_details(helper_path, HELPER_BUNDLE_ID, team_id)
        helper_requirements.add(helper_csreq)
    if len(helper_requirements) != 1:
        raise RuntimeError("packaged screen capture helpers do not share one stable identity")
    helper_csreq = next(iter(helper_requirements))
    _, renderer_helper_csreq = signing_details(
        find_renderer_helper(signing_app_path),
        RENDERER_HELPER_BUNDLE_ID,
        team_id,
    )

    requirements_by_client = {
        APP_BUNDLE_ID: app_csreq,
        HELPER_BUNDLE_ID: helper_csreq,
        RENDERER_HELPER_BUNDLE_ID: renderer_helper_csreq,
    }
    if args.require_native_codex:
        ensure_native_codex_app()
    native_grants = native_codex_grants(required=True) if args.require_native_codex else []
    grants = build_grants(requirements_by_client) + native_grants
    capture_grants = [grant for grant in grants if grant[0] in CAPTURE_SERVICES]

    if args.resolve_capture_prompts_only:
        verify_permissions(tcc_db, capture_grants)
        print(json.dumps({"success": True, "mode": "resolve-capture-prompts-only",
                          **resolve_managed_capture_prompts()}))
        return
    repaired_supervisor_identity = repair_supervisor_launch_identity(launch_agent_plist, app_path)
    permission_dialog_baseline = permission_dialog_pids(os.getuid())
    if args.grant_system_services:
        user_changed = grant_permissions(tcc_db, capture_grants)
        system_result = grant_system_permissions(system_tcc_db, grants)
        permissions_changed = user_changed or system_result['changed']
        verified_user_grants = capture_grants
    else:
        permissions_changed = grant_permissions(tcc_db, grants)
        system_result = {"changed": False, "grants": 0}
        verified_user_grants = grants
    reloaded_user_tccd = permissions_changed and not args.no_reload_tccd
    if reloaded_user_tccd:
        if args.grant_system_services:
            subprocess.run(["sudo", "-n", "/usr/bin/pkill", "-TERM", "-x", "tccd"],
                           capture_output=True, text=True, check=False, timeout=10)
        reload_user_tccd()
    verify_permissions(tcc_db, verified_user_grants)
    native_grant_epoch = max(latest_native_grant_epoch(tcc_db, verified_user_grants), system_result.get("nativeGrantEpoch", 0))
    native_helper_refresh = refresh_native_codex_helpers(native_grant_epoch) if native_grants and not args.no_reload_tccd else None
    stale_permission_dialog_cleanup = (
        dismiss_stale_permission_dialogs(ignore_pids=permission_dialog_baseline)
        if reloaded_user_tccd
        else {"dismissed": False, "terminatedPids": [], "forceKilledPids": []}
    )
    capture_prompt_cleanup = resolve_managed_capture_prompts(include_native_codex=bool(native_grants))
    consent_helper = install_native_capture_consent_helper(args.install_native_consent_helper_source)
    browser_host = install_native_browser_host() if native_grants else None
    print(
        json.dumps(
            {
                "success": True,
                "capturePromptCleanup": capture_prompt_cleanup,
                "app": str(app_path),
                "signingApp": str(signing_app_path),
                "teamId": team_id,
                "services": list(CAPTURE_SERVICES + INPUT_CONTROL_SERVICES),
                "systemGrants": system_result['grants'],
                "expectedSystemGrants": len(grants) if args.grant_system_services else 0,
                "clients": sorted({client for service, client, _ in capture_grants}),
                "nativeCodexClients": sorted({client for _, client, _ in native_grants}),
                "nativeHelperRefresh": native_helper_refresh,
                "nativeConsentHelper": consent_helper,
                "nativeBrowserHost": browser_host,
                "inputControlClients": sorted({client for service, client, _ in grants if service in INPUT_CONTROL_SERVICES}),
                "permissionsChanged": permissions_changed,
                "reloadedUserTccd": reloaded_user_tccd,
                "dismissedStalePermissionDialog": stale_permission_dialog_cleanup["dismissed"],
                "stalePermissionDialogCleanup": stale_permission_dialog_cleanup,
                "repairedSupervisorIdentity": repaired_supervisor_identity,
            },
            sort_keys=True,
        )
    )


if __name__ == "__main__":
    main()
