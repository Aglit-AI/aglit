"""Prove exact npm member bytes against an explicitly supplied trusted pnpm lock.

This module grants no scanner exemption. Callers must supply the release source's
lock bytes, preserve all archive/path/native checks, and separately consume proof.
No installed package metadata, filename, or node_modules prefix is evidence.
"""
import base64
import hashlib
import http.client
import json
import re
import socket
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit


class ProofUnavailable(Exception):
    pass


def require(value):
    if not value:
        raise ProofUnavailable('public-npm-proof-unavailable')


PACKAGE = r'(?:@[a-z0-9][a-z0-9._-]{0,127}/)?[a-z0-9][a-z0-9._-]{0,127}'
VERSION = r'[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?'


def package_member(name):
    """Use the nearest complete package segment; never a prefix/substring match."""
    require(type(name) is str and 0 < len(name) <= 2048 and '\\' not in name and
            not name.startswith('/') and not re.search(r'[\x00-\x1f\x7f:]', name))
    parts = name.rstrip('/').split('/')
    require(all(part not in ('', '.', '..') for part in parts))
    # The packaging hook copies this pinned npm dependency to a single native
    # resource. This only locates a member: complete registry/SRI byte proof is
    # still required before any finding may be classified as public.
    logical = name.removeprefix('Aglit AI.app/')
    for prefix in ('Contents/Resources/open-computer-use/', 'resources/open-computer-use/'):
        if logical.startswith(prefix):
            return 'open-computer-use', logical[len(prefix):]
    # npm ships its bundled node_modules inside the registry tarball. This
    # exact packaging role proves those bytes against npm's archive, including
    # when a bundled dependency is absent from the top-level lockfile.
    bootstrap = 'Contents/Resources/customer-cli-bootstrap/node_modules/npm/'
    if logical.startswith(bootstrap):
        return 'npm', logical[len(bootstrap):]
    positions = [at for at, part in enumerate(parts) if part == 'node_modules']
    if not positions:
        return None
    at = positions[-1] + 1
    if at >= len(parts):
        return None
    count = 2 if parts[at].startswith('@') else 1
    if at + count >= len(parts):
        return None
    package = '/'.join(parts[at:at + count])
    if not re.fullmatch(PACKAGE, package):
        return None
    return package, '/'.join(parts[at + count:])


def connect_registry(address, timeout, source_address=None):
    host, port = address
    if host == 'registry.npmjs.org':
        # macOS can return a dozen unreachable IPv6 addresses before IPv4.
        # Give IPv4 one short attempt, keeping the normal resolver as fallback.
        try:
            ipv4 = socket.gethostbyname(host), port
            connection = socket.create_connection(ipv4, min(3, timeout), source_address)
        except OSError:
            pass
        else:
            connection.settimeout(timeout)
            return connection
    return socket.create_connection(address, timeout, source_address)


class RegistryConnection(http.client.HTTPSConnection):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # Preserve the original hostname for SNI and certificate verification.
        self._create_connection = connect_registry


class RegistryHandler(urllib.request.HTTPSHandler):
    def https_open(self, request):
        return self.do_open(RegistryConnection, request)


class RegistryOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        parsed = urlsplit(new_url)
        require(parsed.scheme == 'https' and parsed.hostname == 'registry.npmjs.org' and
                parsed.port in (None, 443) and not any((parsed.username, parsed.password,
                                                       parsed.query, parsed.fragment)))
        return super().redirect_request(request, fp, code, message, headers, new_url)


# Upstream email literals are pinned by length, offset and SHA-256 of the exact
# published bytes: the proof stays byte-exact without copying third-party
# addresses into this repository.
# (role, category, package, version, path, bytes, sha256, context bytes,
#  match offset, match bytes, context sha256, match sha256)
_COPIED_EMAIL_LITERALS = (
    ('dotenv-uri-format-example', 'email-address', 'dotenv', '16.6.1', 'lib/main.js', 10703,
     '3381601545980775b6ecd2bf078ce369a3b24316e10a3182ab78811f01dc83b5',
     138, 77, 20,
     '2576cdf9f6c469e4132bdf2da7851e671290d0b968015acf3abb84f99fc6254e',
     '844ec3acd815eb5cd1ed5fcd679016e0fed60c434b9cdcf7d63ab9a5ea0d73b0'),
    ('undici-websocket-license-attribution', 'email-address', 'undici', '7.29.0', 'lib/web/websocket/frame.js', 3414,
     'd848070d5865bcec4e85d8b5785b6dd3ab4fbc388b28e3cfcad9805c1a83a789',
     56, 38, 17,
     'f82fc066e1840224d9ac668e71a3d6a2ed7c82f9f5a2dcb106b6edcb4003202c',
     '439caf3a901bc93070a23184327bd78ce9ecc9384d1356abacb91d6f611e493c'),
    ('undici-websocket-license-attribution', 'email-address', 'undici', '7.30.1', 'lib/web/websocket/frame.js', 3414,
     'd848070d5865bcec4e85d8b5785b6dd3ab4fbc388b28e3cfcad9805c1a83a789',
     56, 38, 17,
     'f82fc066e1840224d9ac668e71a3d6a2ed7c82f9f5a2dcb106b6edcb4003202c',
     '439caf3a901bc93070a23184327bd78ce9ecc9384d1356abacb91d6f611e493c'),
    ('systeminformation-package-author', 'email-address', 'systeminformation', '5.25.11', 'package.json', 1903,
     'e77d204db8b2ebf52235b86bed3b87bed723b57baa86aa110372e6cd0f01039f',
     96, 31, 32,
     '8f1fca9081650780b7380f055e665f232adf47b7d6a72110544079ed5edb9cd3',
     'e7dbbadcb049fb33a56aa8b0d35cf9301c2fea84a3cff293ded404cbfce89f9d'),
    ('google-cloud-logging-bucket-add-group', 'email-address', '@google-cloud/logging', '11.2.1', 'build/src/index.js', 39704,
     '342feba8cce296f9812c8751514a0a8e954bf1672c5d03640c8eb4906e6f57ed',
     34, 11, 21,
     '797966dbde65c32e7ecfac0587c5958d795b05efd68b0802bbd26fc661eaca24',
     'da1c9e5b01b5789411216185adaa6aadaf511de78c6690f6bcd7b7eb8fd194be'),
    ('google-cloud-logging-dataset-group', 'email-address', '@google-cloud/logging', '11.2.1', 'build/src/index.js', 39704,
     '342feba8cce296f9812c8751514a0a8e954bf1672c5d03640c8eb4906e6f57ed',
     36, 14, 21,
     '8e6e484646721b1d70ae94758d032aac8dcaed27dde4a50527c4bda555146708',
     'da1c9e5b01b5789411216185adaa6aadaf511de78c6690f6bcd7b7eb8fd194be'),
    ('google-cloud-logging-topic-members', 'email-address', '@google-cloud/logging', '11.2.1', 'build/src/index.js', 39704,
     '342feba8cce296f9812c8751514a0a8e954bf1672c5d03640c8eb4906e6f57ed',
     64, 25, 37,
     '5d2a976ac96047fb4a7b5769debfab5fe3c6b23133dd2dc9fb52fbe0ded82efe',
     '2c3e1a23cec8705050f9a19fa714b108d2f6085df950211b0627a5de61be16cf'),
)


# Only these reviewed public texts may be recognized in their fixed bundles.
# Full upstream source files must still match the release lock's registry tarball.
# Neither a package name nor the email alone grants a finding exemption.
_COPIED_LITERALS = (
    ('google-gax-client-certificate-key-regex', 'private-key', 'google-gax', '4.6.1', 'build/src/grpc.js', 21475,
     '04be99b61216b959a1f7c088a89e5325b27d9e8f5922a93e36576f1896fa1362',
     b'/(?<key>-----BEGIN PRIVATE KEY-----.*?-----END PRIVATE KEY-----)/s',
     b'-----BEGIN PRIVATE KEY-----'),
)


def _copied_literal_rules():
    """Both literal tables as (..., context bytes, offset, match bytes, hashes)."""
    for role, category, package, version, relative, size, digest, context, match in _COPIED_LITERALS:
        offset = context.find(match)
        if offset < 0:
            continue  # an inconsistent entry proves nothing
        yield (role, category, package, version, relative, size, digest, len(context),
               offset, len(match), hashlib.sha256(context).hexdigest(),
               hashlib.sha256(match).hexdigest())
    yield from _COPIED_EMAIL_LITERALS


def copied_literal_member(member, platform, role=None):
    """Select only a measured bundle and its own fixed copied-literal roles."""
    root = {'mac': 'Contents/Resources/app.asar.unpacked/',
            'win': 'resources/app.asar.unpacked/'}.get(platform)
    roles = ()
    if root is not None and member == root + 'dist-electron/desktop-app/electron/automerge_wasm_bg.wasm':
        roles = ('automerge-public-wasm-build-profile',)
    if root is not None and member == root + 'dist-electron/desktop-app/electron/main.js':
        roles = ('dotenv-uri-format-example', 'undici-websocket-license-attribution')
    # Both guest workers are identical in the Mac and Windows distributions.
    # Verify the exact Undici notice and lock-pinned upstream file below.
    elif platform in ('mac', 'win') and member in (
            root + 'dist-electron/desktop-app/electron/customer-mac-guest-worker.js',
            root + 'dist-electron/desktop-app/electron/customer-windows-guest-worker.js'):
        roles = ('undici-websocket-license-attribution',)
    elif (platform == 'mac' and member == root +
          'dist-electron/desktop-app/standalone/mcp-stdio-server.bundle.js'):
        roles = ('undici-websocket-license-attribution',)
    elif (platform in ('mac', 'win') and member == root +
          'dist-electron/desktop-app/electron/runtime-generation-supervisor.js'):
        roles = ('undici-websocket-license-attribution',)
    elif (platform == 'win' and member == root +
          'dist-electron/desktop-app/standalone/mcp-stdio-server.bundle.js'):
        roles = ('undici-websocket-license-attribution',)
    elif (platform in ('mac', 'win') and member in (
            'node_modules/@aglit-ai/root-workspace/dist/tools/custom_web_gmail/vendor/undici.cjs',
            'node_modules/@aglit-ai/root-workspace/dist/tools/custom_web_gmail/vendor/undici.mjs',
            'node_modules/@aglit-ai/root-workspace/dist/tools/custom_web_google_sheets/vendor/undici.cjs',
            'node_modules/@aglit-ai/root-workspace/dist/tools/custom_web_google_sheets/vendor/undici.mjs')):
        roles = ('undici-websocket-license-attribution',)
    return bool(roles) if role is None else role in roles


class Provenance:
    MAX_SOURCES = 1024
    MAX_ARCHIVE = 512 * 1024**2
    MAX_FETCHED = 2 * 1024**3
    MAX_EXPANDED = 8 * 1024**3
    MAX_MEMBER = 2 * 1024**3
    MAX_ENTRIES = 150000
    MAX_MANIFEST = 64 * 1024
    MAX_ENCODED_SOURCE = 2 * 1024**2

    def __init__(self, lock_bytes, mac_native_source=None):
        require(type(lock_bytes) is bytes and 0 < len(lock_bytes) <= 4 * 1024**2)
        self.lock_sha256 = hashlib.sha256(lock_bytes).hexdigest()
        # Only the exact committed pnpm scalar+inline SHA512 resolution shape is
        # supported. Other registries, aliases, git/file/workspace dependencies,
        # peer snapshots and alternate YAML syntax acquire no proof accidentally.
        text = lock_bytes.decode('utf-8', errors='strict')
        pattern = re.compile(r"^  ('?)(" + PACKAGE + ')@(' + VERSION +
                             r")\1:\n    resolution: \{integrity: (sha512-[A-Za-z0-9+/]+={0,2})\}\n", re.M)
        self.sources = {}
        for match in pattern.finditer(text):
            package, version, sri = match[2], match[3], match[4]
            raw = base64.b64decode(sri[7:], validate=True)
            require(len(raw) == 64 and base64.b64encode(raw).decode() == sri[7:])
            key = package, version
            require(key not in self.sources)
            self.sources[key] = sri
        require(0 < len(self.sources) <= 20000)
        self.cache, self.fetches, self.fetched, self.expanded, self.entries = {}, 0, 0, 0, 0
        require(mac_native_source is None or callable(mac_native_source))
        self.mac_native_source = mac_native_source
        self.native_signature_bytes = 0
        # Windows inspects both the ZIP and extracted installer; its observed
        # cold ZIP pass alone takes 27 minutes. Keep source proof inside the
        # 59-minute native guardian, with four minutes left for safe closure.
        # Other platforms retain their existing 25-minute proof deadline.
        # Every SRI, archive, entry, byte and exact-member check still applies.
        self.deadline = time.monotonic() + (3300 if sys.platform == 'win32' else 1500)
        handlers = [RegistryOnly()]
        if sys.platform == 'darwin':
            handlers.append(RegistryHandler())
        self.opener = urllib.request.build_opener(*handlers)

    def _inventory(self, package, version):
        try:
            return self._load_inventory(package, version)
        except Exception as error:
            # Diagnostics cannot replace an exception, admit bytes or expose
            # remote messages, artifact members, URLs or local traceback paths.
            try:
                known = (type(package) is str and type(version) is str and
                         re.fullmatch(PACKAGE, package) is not None and
                         len(version) <= 128 and re.fullmatch(VERSION, version) is not None and
                         (package, version) in self.sources)
                classes = {'ProofUnavailable', 'HTTPError', 'URLError', 'TimeoutError',
                           'ConnectionError', 'ConnectionResetError', 'OSError', 'SSLError',
                           'SSLCertVerificationError', 'ReadError', 'CompressionError',
                           'EOFError', 'UnicodeDecodeError', 'ValueError', 'KeyError'}
                def error_class(value):
                    name = type(value).__name__
                    return name if name in classes else 'Other'
                line, trace = 0, error.__traceback__
                while trace is not None:
                    if trace.tb_frame.f_code is Provenance._load_inventory.__code__:
                        line = trace.tb_lineno
                    trace = trace.tb_next
                status = getattr(error, 'code', None)
                status = status if error_class(error) == 'HTTPError' and type(status) is int and 100 <= status <= 599 else None
                cause = getattr(error, 'reason', None)
                counter = lambda value: value if type(value) is int and 0 <= value <= 2**53 - 1 else 0
                record = {
                    'kind': 'aglit-public-npm-source-failure-v1',
                    'package': package if known else None, 'version': version if known else None,
                    'line': line, 'errorClass': error_class(error),
                    'causeClass': error_class(cause) if isinstance(cause, BaseException) else None,
                    'httpStatus': status, 'fetches': counter(self.fetches),
                    'fetchedBytes': counter(self.fetched), 'expandedBytes': counter(self.expanded),
                    'entries': counter(self.entries), 'deadlineExpired': time.monotonic() >= self.deadline,
                }
                encoded = json.dumps(record, separators=(',', ':'), allow_nan=False)
                diagnostic = 'Public npm source failure: ' + encoded + '\n'
                if len(diagnostic.encode('utf-8')) <= 1024:
                    sys.stderr.write(diagnostic)
                    sys.stderr.flush()
            except Exception:
                pass
            raise

    def _open(self, request):
        """Retry only opening the fixed registry request, never response bytes."""
        for attempt in range(3):
            remaining = self.deadline - time.monotonic()
            require(self.fetches < self.MAX_SOURCES and remaining > 0)
            self.fetches += 1
            try:
                return self.opener.open(request, timeout=min(30, remaining))
            except (urllib.error.URLError, ConnectionResetError,
                    ConnectionAbortedError, TimeoutError) as error:
                reason = error.reason if type(error) is urllib.error.URLError else error
                delay = attempt + 1
                if (type(reason) not in (ConnectionResetError, ConnectionAbortedError, TimeoutError) or
                        attempt == 2 or self.fetches >= self.MAX_SOURCES or
                        time.monotonic() + delay >= self.deadline):
                    raise
                time.sleep(delay)

    def _load_inventory(self, package, version):
        key = package, version
        if key in self.cache:
            return self.cache[key]
        require(key in self.sources and self.fetches < self.MAX_SOURCES and
                time.monotonic() < self.deadline)
        url = 'https://registry.npmjs.org/' + package + '/-/' + package.split('/')[-1] + '-' + version + '.tgz'
        request = urllib.request.Request(url, headers={'User-Agent': 'aglit-release-public-npm-inspector'})
        with tempfile.TemporaryFile() as saved:
            digest, archive_sha256, size = hashlib.sha512(), hashlib.sha256(), 0
            # No credentials or arbitrary artifact-supplied URLs enter this request.
            with self._open(request) as response:
                while chunk := response.read(1024 * 1024):
                    size += len(chunk)
                    self.fetched += len(chunk)
                    require(size <= self.MAX_ARCHIVE and self.fetched <= self.MAX_FETCHED and
                            time.monotonic() < self.deadline)
                    digest.update(chunk)
                    archive_sha256.update(chunk)
                    saved.write(chunk)
            require('sha512-' + base64.b64encode(digest.digest()).decode() == self.sources[key])
            saved.seek(0)
            files, directories, names, aliases, native_files = {}, set(), set(), [], {}
            manifest, archive_root, encoded_wasm = None, None, []
            with tarfile.open(fileobj=saved, mode='r:gz') as archive:
                for entry in archive:
                    self.entries += 1
                    require(self.entries <= self.MAX_ENTRIES and time.monotonic() < self.deadline)
                    path = entry.name.rstrip('/')
                    parts = path.split('/')
                    require(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,254}', parts[0]) and
                            all(part not in ('', '..') for part in parts) and
                            not re.search(r'[\x00-\x1f\x7f:\\]', path) and path not in names)
                    names.add(path)
                    if archive_root is None:
                        archive_root = parts[0]
                    require(parts[0] == archive_root and (len(parts) > 1 or entry.isdir()))
                    redundant = '.' in parts
                    # Public tar aliases grant no new member: a regular-file copy
                    # must equal a separately present canonical member in full.
                    require(not redundant or entry.isfile())
                    relative = '/'.join(part for part in parts[1:] if part != '.')
                    if entry.isdir():
                        directories.add(relative)
                        continue
                    # Symlinks/hardlinks/devices never receive a file-byte proof;
                    # nothing is extracted and no link target is followed.
                    if not entry.isfile():
                        continue
                    require(0 <= entry.size <= self.MAX_MEMBER)
                    self.expanded += entry.size
                    require(self.expanded <= self.MAX_EXPANDED)
                    body = archive.extractfile(entry)
                    require(body is not None)
                    member_sha256, seen = hashlib.sha256(), 0
                    manifest_capture = not redundant and relative == 'package.json' and entry.size <= self.MAX_MANIFEST
                    wasm_capture = (not redundant and package == '@excalidraw/excalidraw'
                                    and re.fullmatch(r'dist/(?:dev|prod)/[A-Za-z0-9_-]{1,128}\.js', relative)
                                    and entry.size <= self.MAX_ENCODED_SOURCE)
                    captured = bytearray() if manifest_capture or wasm_capture else None
                    native_saved = None
                    try:
                        with body:
                            while chunk := body.read(1024 * 1024):
                                if (seen == 0 and not redundant and self.mac_native_source is not None
                                        and chunk[:4] in (b'\xcf\xfa\xed\xfe', b'\xca\xfe\xba\xbe')):
                                    native_saved = tempfile.TemporaryFile()
                                seen += len(chunk)
                                require(seen <= entry.size and time.monotonic() < self.deadline)
                                member_sha256.update(chunk)
                                if captured is not None:
                                    captured.extend(chunk)
                                if native_saved is not None:
                                    native_saved.write(chunk)
                        require(seen == entry.size)
                        if native_saved is not None:
                            native_saved.seek(0)
                            try:
                                native = self.mac_native_source(native_saved, seen,
                                                                member_sha256.hexdigest())
                            except Exception:
                                native = None
                            if native is not None:
                                self.native_signature_bytes += len(native['originalSignatureBytes'])
                                require(self.native_signature_bytes <= 128 * 1024**2)
                                native_files[relative] = native
                    finally:
                        if native_saved is not None:
                            native_saved.close()
                    if redundant:
                        aliases.append((relative, (seen, member_sha256.hexdigest())))
                        require(len(aliases) <= 1024)
                        continue
                    if manifest_capture:
                        manifest = bytes(captured)
                    if wasm_capture:
                        for value in re.finditer(rb'(["\'`])([A-Za-z0-9+/]{4096,}={0,2})\1', bytes(captured)):
                            encoded = value[2]
                            try:
                                decoded = base64.b64decode(encoded, validate=True)
                            except ValueError:
                                continue
                            if (not decoded.startswith(b'\0asm\1\0\0\0')
                                    or base64.b64encode(decoded) != encoded):
                                continue
                            encoded_wasm.append({'sourcePath': relative, 'sourceBytes': seen,
                                                 'sourceSha256': member_sha256.hexdigest(),
                                                 'encodedBytes': len(encoded),
                                                 'encodedSha256': hashlib.sha256(encoded).hexdigest(),
                                                 'decodedBytes': len(decoded),
                                                 'decodedSha256': hashlib.sha256(decoded).hexdigest()})
                            require(len(encoded_wasm) <= 32)
                    files[relative] = (seen, member_sha256.hexdigest())
                    for at in range(1, len(parts) - 1):
                        directories.add('/'.join(parts[1:at + 1]))
            require('package.json' in files and
                    all(files.get(relative) == observation for relative, observation in aliases))
        result = {'package': package, 'version': version, 'url': url,
                  'integrity': self.sources[key], 'archiveBytes': size,
                  'archiveSha256': archive_sha256.hexdigest(),
                  'files': files, 'directories': directories, 'packageJson': manifest,
                  'archiveRoot': archive_root, 'encodedWasm': encoded_wasm,
                  'nativeFiles': native_files}
        self.cache[key] = result
        return result

    def _manifest_proof(self, source, length, sha256):
        # Reconstruct only the reviewed dependency transform FROM PUBLIC SOURCE.
        # The artifact is never parsed or cleaned: every derived byte must match.
        raw = source.get('packageJson')
        builder = ('app-builder-lib', '26.15.3')
        transformer = (4707, '0c4e855d5c9c6682a165c78dfc7206f35b17fd57321627cbb5259dce433c6ec9')
        if (type(raw) is not bytes or not 0 < len(raw) <= self.MAX_MANIFEST
                or source['files'].get('package.json') != (len(raw), hashlib.sha256(raw).hexdigest())
                or builder not in self.sources):
            return None
        def unique(pairs):
            value = {}
            for key, item in pairs:
                if key in value:
                    raise ValueError('Duplicate manifest key')
                value[key] = item
            return value
        def nonfinite(_):
            raise ValueError('Non-finite manifest value')
        try:
            data = json.loads(raw.decode('utf-8'), object_pairs_hook=unique, parse_constant=nonfinite)
            if (type(data) is not dict or data.get('name') != source['package']
                    or data.get('version') != source['version']):
                return None
            ignored = {'dist', 'gitHead', 'build', 'jspm', 'ava', 'xo', 'nyc',
                       'eslintConfig', 'contributors', 'bundleDependencies', 'tags', 'bugs'}
            deps = data.get('dependencies')
            remove_babel = type(deps) is dict and not any(key.startswith('babel') for key in deps)
            for scripts, keywords in ((True, True), (True, False), (False, True), (False, False)):
                cleaned = {key: value for key, value in data.items() if not (
                    key.startswith('_') or key in ignored or scripts and key == 'scripts'
                    or keywords and key == 'keywords' or remove_babel and key == 'babel')}
                if len(cleaned) == len(data):
                    continue
                encoded = json.dumps(cleaned, ensure_ascii=False, indent=2, allow_nan=False).encode()
                if len(encoded) != length or hashlib.sha256(encoded).hexdigest() != sha256:
                    continue
                code = self._inventory(*builder)
                if code['files'].get('out/fileTransformer.js') != transformer:
                    return None
                return {key: source[key] for key in ('package', 'version', 'url', 'integrity',
                                                    'archiveBytes', 'archiveSha256')} | {
                    'sourcePath': source['archiveRoot'] + '/package.json', 'sourceBytes': len(raw),
                    'sourceSha256': hashlib.sha256(raw).hexdigest(), 'bytes': length,
                    'sha256': sha256, 'sourceLockSha256': self.lock_sha256,
                    'transformation': 'electron-builder-26.15.3-dependency-metadata',
                    'removePackageScripts': scripts, 'removePackageKeywords': keywords,
                    'transformerSourceSha256': transformer[1], 'transformerIntegrity': code['integrity']}
        except (ValueError, TypeError, UnicodeError, RecursionError):
            return None
        return None

    def prove_locked_member(self, package, version, integrity, relative, size, digest):
        """Exact member of a separately pinned archive in the release lock."""
        require(self.sources.get((package, version)) == integrity)
        try:
            source = self._inventory(package, version)
            return source['archiveRoot'] == 'package' and source['files'].get(relative) == (size, digest)
        except Exception:
            raise ProofUnavailable('public-npm-proof-unavailable') from None

    def prove(self, name, length, sha256):
        """Return an exact public-origin record or None, never inferred publicity."""
        require(type(length) is int and 0 <= length <= self.MAX_MEMBER and
                type(sha256) is str and re.fullmatch('[a-f0-9]{64}', sha256))
        member = package_member(name)
        if member is None:
            return None
        package, relative = member
        for key in sorted(self.sources):
            if key[0] != package:
                continue
            try:
                source = self._inventory(*key)
            except Exception:
                # Download/decoding errors never echo URL responses or local paths.
                raise ProofUnavailable('public-npm-proof-unavailable') from None
            if source['files'].get(relative) == (length, sha256):
                return {key: source[key] for key in ('package', 'version', 'url', 'integrity',
                                                    'archiveBytes', 'archiveSha256')} | {
                    'sourcePath': source['archiveRoot'] + '/' + relative, 'bytes': length,
                    'sha256': sha256, 'sourceLockSha256': self.lock_sha256}
            if relative == 'package.json':
                try:
                    proof = self._manifest_proof(source, length, sha256)
                except Exception:
                    raise ProofUnavailable('public-npm-proof-unavailable') from None
                if proof is not None:
                    return proof
        return None

    def mac_native_member(self, name):
        # The sole copied Framework has one exact source member; no directory
        # or package family confers public-byte proof.
        logical = name.removeprefix('Aglit AI.app/')
        if logical == 'Contents/Frameworks/libvips-cpp.8.18.3.dylib':
            return '@img/sharp-libvips-darwin-arm64', 'lib/libvips-cpp.8.18.3.dylib'
        if logical == 'Contents/Frameworks/libvips-cpp.8.18.7.dylib':
            return '@img/sharp-libvips-darwin-arm64', 'lib/libvips-cpp.8.18.7.dylib'
        return package_member(name)

    def prove_native_profile_ranges(self, name, stream, length, platform, normalizer):
        if platform != 'mac' or self.mac_native_source is None:
            return None
        logical = name.removeprefix('Aglit AI.app/')
        prefix = 'Contents/Resources/app.asar.unpacked/node_modules/open-computer-use/'
        members = {
            'dist/Open Computer Use.app/Contents/Resources/LockedUse/OCU Guardian.app/Contents/MacOS/OCUGuardian':
                (7045536, '973eae63d46f06c067783ed4e9655ba0a134691f5f238ba4b8d5dae53469851b'),
            'dist/Open Computer Use.app/Contents/Resources/LockedUse/OCULockAuth.bundle/Contents/MacOS/OCULockAuth':
                (205488, '76b9d1f677a7cef67bfde178de3e66f2d987f9111dcba60dcb22a68cba91589a'),
            'dist/Open Computer Use.app/Contents/Resources/LockedUse/OCULockInstaller':
                (6404608, '85bb75b50b8d4314ceb03751f43bc1a750bd1d209bf7215eac1b176df2a9b116'),
            'dist/Open Computer Use.app/Contents/Resources/LockedUse/OCULockService':
                (6529152, '3a4d989cbe6b5a48f3ac42728b0665e5267a6d520aa22c0870ff885c631edb70'),
            'dist/Open Computer Use.app/Contents/MacOS/OpenComputerUse':
                (7220048, '9bf809577824ffe38b36c35270e73c864581e2314d964aa639e329019b1b2dc0'),
        }
        relative = logical.removeprefix(prefix)
        if not logical.startswith(prefix) or relative not in members:
            return None
        key = ('open-computer-use', '1.1.3')
        if key not in self.sources:
            return None
        source = self._inventory(*key)
        row = source['nativeFiles'].get(relative)
        if row is None or source['files'].get(relative) != members[relative]:
            return None
        require(row.get('sourceBytes') == source['files'][relative][0]
                and row.get('sourceSha256') == source['files'][relative][1])
        stream.seek(0)
        return normalizer(stream, length, row)

    def prove_native_prefix(self, name, stream, length, sha256, platform, normalizer):
        if platform != 'mac' or self.mac_native_source is None:
            return None
        require(type(length) is int and 0 < length <= self.MAX_MEMBER and
                type(sha256) is str and re.fullmatch('[a-f0-9]{64}', sha256)
                and callable(normalizer))
        member = self.mac_native_member(name)
        if member is None:
            return None
        package, relative = member
        for key in sorted(self.sources):
            if key[0] != package:
                continue
            try:
                source = self._inventory(*key)
            except Exception:
                raise ProofUnavailable('public-npm-proof-unavailable') from None
            row = source['nativeFiles'].get(relative)
            if row is None:
                continue
            # Metadata is usable only for the same complete public member.
            require(source['files'].get(relative) ==
                    (row['sourceBytes'], row['sourceSha256']))
            try:
                stream.seek(0)
                digest, prefix = normalizer(stream, length, row,
                    original_signature_bytes=row['originalSignatureBytes'])
            except Exception:
                continue
            if digest == row['codePrefixSha256'] and prefix == row['codePrefixBytes']:
                return prefix
        return None

    def prove_copied_automerge_profile(self, member, body, start, end, category, platform):
        # This copied resource is byte-identical to the selected lock's public
        # npm artifact. Prove only the measured upstream build-path findings;
        # every other category and all remaining bytes retain ordinary scanning.
        if (not copied_literal_member(member, platform, 'automerge-public-wasm-build-profile')
                or category != 'developer-profile' or type(body) is not bytes
                or len(body) != 3644225 or not body.startswith(b'\x00asm\x01\x00\x00\x00')
                or hashlib.sha256(body).hexdigest() !=
                   '2a613b3ba557689889eadd66a54732223859be0f9a45b933d1512d8f2686367a'
                or type(start) is not int or type(end) is not int
                or not 0 <= start < end <= len(body)
                or hashlib.sha256(body[start:end]).hexdigest() !=
                   '0d9f74285dfd125ba0536fc6f1719fc58502de65ba596ef1700a01005ea0f42c'
                or ('@automerge/automerge', '3.5.0') not in self.sources):
            return None
        source = self._inventory('@automerge/automerge', '3.5.0')
        relative = 'dist/cjs/automerge_wasm_bg.wasm'
        if source['files'].get(relative) != (len(body), hashlib.sha256(body).hexdigest()):
            return None
        return {key: source[key] for key in ('package', 'version', 'url', 'integrity',
                                            'archiveBytes', 'archiveSha256')} | {
            'role': 'automerge-public-wasm-build-profile',
            'sourcePath': source['archiveRoot'] + '/' + relative,
            'sourceBytes': len(body), 'sourceSha256': hashlib.sha256(body).hexdigest(),
            'sourceLockSha256': self.lock_sha256, 'start': start, 'end': end}

    def prove_renderer_public_wasm(self, member, body, start, end, category, platform):
        root = {'mac': 'Contents/Resources/app.asar.unpacked/',
                'win': 'resources/app.asar.unpacked/'}.get(platform)
        if (root is None or type(member) is not str
                or not re.fullmatch(r'dist/assets/[A-Za-z0-9_-]{1,128}\.js', member.removeprefix(root))
                or category != 'access-token' or type(body) is not bytes
                or not 0 < len(body) <= 64 * 1024**2
                or type(start) is not int or type(end) is not int
                or not 0 <= start < end <= len(body)):
            return None
        for quote in (b'`', b'"', b"'"):
            begin = body.rfind(quote, max(0, start - self.MAX_ENCODED_SOURCE), start)
            finish = body.find(quote, end, min(len(body), end + self.MAX_ENCODED_SOURCE))
            if begin < 0 or finish < end:
                continue
            literal = body[begin + 1:finish]
            if not 4096 <= len(literal) <= self.MAX_ENCODED_SOURCE:
                continue
            digest = hashlib.sha256(literal).hexdigest()
            for key in sorted(self.sources):
                if key[0] != '@excalidraw/excalidraw':
                    continue
                try:
                    source = self._inventory(*key)
                except Exception:
                    raise ProofUnavailable('public-npm-proof-unavailable') from None
                for public in source['encodedWasm']:
                    if (public['encodedBytes'], public['encodedSha256']) != (len(literal), digest):
                        continue
                    return {name: source[name] for name in ('package', 'version', 'url', 'integrity',
                                                           'archiveBytes', 'archiveSha256')} | public | {
                        'role': 'complete-public-excalidraw-wasm-literal',
                        'sourcePath': source['archiveRoot'] + '/' + public['sourcePath'],
                        'sourceLockSha256': self.lock_sha256, 'start': start, 'end': end}
        return None

    def prove_renderer_keyword_table(self, member, body, start, end, category, platform):
        root = {'mac': 'Contents/Resources/app.asar.unpacked/',
                'win': 'resources/app.asar.unpacked/'}.get(platform)
        if (root is None or type(member) is not str
                or not re.fullmatch(r'dist/assets/[A-Za-z0-9_-]{1,128}\.js', member.removeprefix(root))
                or category != 'email-address' or type(body) is not bytes
                or not 0 < len(body) <= 64 * 1024**2
                or type(start) is not int or type(end) is not int
                or not 0 <= start < end <= len(body)
                or ('highlight.js', '11.11.1') not in self.sources):
            return None
        for quote in (b'`', b'"', b"'"):
            begin = body.rfind(quote, max(0, start - 4096), start)
            finish = body.find(quote, end, min(len(body), end + 4096))
            if begin < 9 or finish < end or body[begin - 9:begin] not in (b'{keyword:', b',keyword:'):
                continue
            literal = body[begin + 1:finish]
            if (len(literal) != 1159 or hashlib.sha256(literal).hexdigest() !=
                    '6f3de990cfd588bca4c406d9bf88483864e9cd5c5bbbfcfc2cbe2d75080de0f9'
                    or not any(body.startswith(b'.split(' + q + b'.' + q + b')', finish + 1)
                               for q in (b'`', b'"', b"'"))):
                continue
            try:
                source = self._inventory('highlight.js', '11.11.1')
            except Exception:
                raise ProofUnavailable('public-npm-proof-unavailable') from None
            expected = (4924, '3a410538d1040627da9f664fc109cd5efa8fef655dffc99612d83e2b5af3548b')
            if source['files'].get('lib/languages/objectivec.js') != expected:
                return None
            return {key: source[key] for key in ('package', 'version', 'url', 'integrity',
                                                'archiveBytes', 'archiveSha256')} | {
                'role': 'public-objectivec-keyword-array',
                'sourcePath': source['archiveRoot'] + '/lib/languages/objectivec.js',
                'sourceBytes': expected[0], 'sourceSha256': expected[1],
                'compiledLiteralSha256': hashlib.sha256(literal).hexdigest(),
                'sourceLockSha256': self.lock_sha256, 'start': start, 'end': end}
        return None

    def prove_renderer_faker_directory_table(self, member, body, start, end, category, platform):
        root = {'mac': 'Contents/Resources/app.asar.unpacked/',
                'win': 'resources/app.asar.unpacked/'}.get(platform)
        if (root is None or type(member) is not str
                or not re.fullmatch(r'dist/assets/[A-Za-z0-9_-]{1,128}\.js', member.removeprefix(root))
                or category != 'developer-profile' or type(body) is not bytes
                or not 0 < len(body) <= 64 * 1024**2
                or type(start) is not int or type(end) is not int
                or not 0 <= start < end <= len(body)
                or ('@faker-js/faker', '10.6.0') not in self.sources):
            return None
        for quote in (b'`', b'"', b"'"):
            begin = body.rfind(quote, max(0, start - 4096), start)
            finish = body.find(quote, end, min(len(body), end + 4096))
            if begin < 0 or finish < end:
                continue
            literal = body[begin + 1:finish]
            if (len(literal) != 554 or hashlib.sha256(literal).hexdigest() !=
                    '954873cf98cda7d2b3d540df3563839bb56ed8aa48a159bc3bb02f31b7731f1c'
                    or not any(body.startswith(b'.split(' + q + b'.' + q + b')', finish + 1)
                               for q in (b'`', b'"', b"'"))):
                continue
            try:
                source = self._inventory('@faker-js/faker', '10.6.0')
            except Exception:
                raise ProofUnavailable('public-npm-proof-unavailable') from None
            expected = (128073, '0be943e2cd5f44280c961b7084e14d4743103e8c424bf47067e2ef86493c06e4')
            if source['files'].get('dist/base-BpJm8uRb.js') != expected:
                return None
            return {key: source[key] for key in ('package', 'version', 'url', 'integrity',
                                                'archiveBytes', 'archiveSha256')} | {
                'role': 'complete-public-faker-directory-table',
                'sourcePath': source['archiveRoot'] + '/dist/base-BpJm8uRb.js',
                'sourceBytes': expected[0], 'sourceSha256': expected[1],
                'compiledLiteralSha256': hashlib.sha256(literal).hexdigest(),
                'sourceLockSha256': self.lock_sha256, 'start': start, 'end': end}
        return None

    def prove_copied_literal(self, member, body, start, end, category, platform):
        """Prove one exact public snippet occurrence, never its containing bundle."""
        renderer = self.prove_copied_automerge_profile(member, body, start, end, category, platform)
        if renderer is None:
            renderer = self.prove_renderer_public_wasm(member, body, start, end, category, platform)
        if renderer is None:
            renderer = self.prove_renderer_keyword_table(member, body, start, end, category, platform)
        if renderer is None:
            renderer = self.prove_renderer_faker_directory_table(member, body, start, end, category, platform)
        if renderer is not None:
            return renderer
        if (not copied_literal_member(member, platform)
                or category not in ('email-address', 'private-key') or type(body) is not bytes

                or not 0 < len(body) <= 64 * 1024**2
                or type(start) is not int or type(end) is not int
                or not 0 <= start < end <= len(body)):
            return None
        for (role, expected_category, package, version, relative, size, digest,
             context_bytes, offset, match_bytes, context_sha256, match_sha256) in _copied_literal_rules():
            if category != expected_category or not copied_literal_member(member, platform, role):
                continue
            at = start - offset
            if (end - start != match_bytes or at < 0 or at + context_bytes > len(body) or
                    hashlib.sha256(body[start:end]).hexdigest() != match_sha256 or
                    hashlib.sha256(body[at:at + context_bytes]).hexdigest() != context_sha256 or
                    (package, version) not in self.sources):
                continue
            try:
                source = self._inventory(package, version)
            except Exception:
                raise ProofUnavailable('public-npm-proof-unavailable') from None
            if source['files'].get(relative) != (size, digest):
                return None
            return {key: source[key] for key in ('package', 'version', 'url', 'integrity',
                                                'archiveBytes', 'archiveSha256')} | {
                'role': role, 'sourcePath': source['archiveRoot'] + '/' + relative,
                'sourceBytes': size, 'sourceSha256': digest,
                'sourceLockSha256': self.lock_sha256,
                'contextSha256': context_sha256,
                'matchSha256': match_sha256,
                'start': start, 'end': end}
        return None

    def path_sources(self, name):
        """Public filename metadata only; callers must still prove file bytes."""
        member = package_member(name)
        if member is None:
            return []
        package, relative = member
        directory_relative = relative.removesuffix('/') if package == 'npm' else relative
        result = []
        for key in sorted(self.sources):
            if key[0] != package:
                continue
            try:
                source = self._inventory(*key)
            except Exception:
                raise ProofUnavailable('public-npm-proof-unavailable') from None
            if relative in source['files']:
                size, digest = source['files'][relative]
                result.append({'kind': 'file', 'bytes': size, 'sha256': digest})
            elif directory_relative in source['directories']:
                result.append({'kind': 'directory'})
        return result
