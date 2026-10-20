"""Prove exact npm member bytes against an explicitly supplied trusted pnpm lock.

This module grants no scanner exemption. Callers must supply the release source's
lock bytes, preserve all archive/path/native checks, and separately consume proof.
No installed package metadata, filename, or node_modules prefix is evidence.
"""
import base64
import hashlib
import re
import tarfile
import tempfile
import time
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


class RegistryOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        parsed = urlsplit(new_url)
        require(parsed.scheme == 'https' and parsed.hostname == 'registry.npmjs.org' and
                parsed.port in (None, 443) and not any((parsed.username, parsed.password,
                                                       parsed.query, parsed.fragment)))
        return super().redirect_request(request, fp, code, message, headers, new_url)


# Only these reviewed public texts may be recognized after bundling into main.
# Full upstream source files must still match the release lock's registry tarball.
# Neither a package name nor the email alone grants a finding exemption.
_COPIED_LITERALS = (
    ('dotenv-uri-format-example', 'dotenv', '16.6.1', 'lib/main.js', 10703,
     '3381601545980775b6ecd2bf078ce369a3b24316e10a3182ab78811f01dc83b5',
     b'INVALID_DOTENV_KEY: Wrong format. Must be in valid uri format like dotenv://:allen@aglit.ai/vault/.env.vault?environment=development',
     b'allen@aglit.ai'),
    ('undici-websocket-license-attribution', 'undici', '7.29.0', 'lib/web/websocket/frame.js', 3414,
     'd848070d5865bcec4e85d8b5785b6dd3ab4fbc388b28e3cfcad9805c1a83a789',
     b'ws. MIT License. Einar Otto Stangvik <allen@aglit.ai>',
     b'allen@aglit.ai'),
)


class Provenance:
    MAX_SOURCES = 1024
    MAX_ARCHIVE = 512 * 1024**2
    MAX_FETCHED = 2 * 1024**3
    MAX_EXPANDED = 8 * 1024**3
    MAX_MEMBER = 2 * 1024**3
    MAX_ENTRIES = 150000

    def __init__(self, lock_bytes):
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
        self.deadline = time.monotonic() + 900
        self.opener = urllib.request.build_opener(RegistryOnly())

    def _inventory(self, package, version):
        key = package, version
        if key in self.cache:
            return self.cache[key]
        require(key in self.sources and self.fetches < self.MAX_SOURCES and
                time.monotonic() < self.deadline)
        self.fetches += 1
        url = 'https://registry.npmjs.org/' + package + '/-/' + package.split('/')[-1] + '-' + version + '.tgz'
        request = urllib.request.Request(url, headers={'User-Agent': 'aglit-release-public-npm-inspector'})
        with tempfile.TemporaryFile() as saved:
            digest, archive_sha256, size = hashlib.sha512(), hashlib.sha256(), 0
            # No credentials or arbitrary artifact-supplied URLs enter this request.
            with self.opener.open(request, timeout=30) as response:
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
            files, directories, names = {}, set(), set()
            with tarfile.open(fileobj=saved, mode='r:gz') as archive:
                for entry in archive:
                    self.entries += 1
                    require(self.entries <= self.MAX_ENTRIES and time.monotonic() < self.deadline)
                    path = entry.name.rstrip('/')
                    parts = path.split('/')
                    require(parts[0] == 'package' and all(part not in ('', '.', '..') for part in parts) and
                            not re.search(r'[\x00-\x1f\x7f:\\]', path) and path not in names)
                    names.add(path)
                    relative = '/'.join(parts[1:])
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
                    with body:
                        while chunk := body.read(1024 * 1024):
                            seen += len(chunk)
                            require(seen <= entry.size and time.monotonic() < self.deadline)
                            member_sha256.update(chunk)
                    require(seen == entry.size)
                    files[relative] = (seen, member_sha256.hexdigest())
                    for at in range(1, len(parts) - 1):
                        directories.add('/'.join(parts[1:at + 1]))
            require('package.json' in files)
        result = {'package': package, 'version': version, 'url': url,
                  'integrity': self.sources[key], 'archiveBytes': size,
                  'archiveSha256': archive_sha256.hexdigest(),
                  'files': files, 'directories': directories}
        self.cache[key] = result
        return result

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
                    'sourcePath': 'package/' + relative, 'bytes': length,
                    'sha256': sha256, 'sourceLockSha256': self.lock_sha256}
        return None

    def prove_copied_literal(self, member, body, start, end, category, platform):
        """Prove one exact public snippet occurrence, never its containing bundle."""
        root = {'mac': 'Contents/Resources/app.asar.unpacked/',
                'win': 'resources/app.asar.unpacked/'}.get(platform)
        if (root is None or member != root + 'dist-electron/desktop-app/electron/main.js'
                or category != 'email-address' or type(body) is not bytes
                or not 0 < len(body) <= 64 * 1024**2
                or type(start) is not int or type(end) is not int
                or not 0 <= start < end <= len(body)):
            return None
        for role, package, version, relative, size, digest, context, match in _COPIED_LITERALS:
            offset = context.index(match)
            at = start - offset
            if (body[start:end] != match or at < 0 or
                    body[at:at + len(context)] != context or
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
                'role': role, 'sourcePath': 'package/' + relative,
                'sourceBytes': size, 'sourceSha256': digest,
                'sourceLockSha256': self.lock_sha256,
                'contextSha256': hashlib.sha256(context).hexdigest(),
                'matchSha256': hashlib.sha256(match).hexdigest(),
                'start': start, 'end': end}
        return None

    def path_sources(self, name):
        """Public filename metadata only; callers must still prove file bytes."""
        member = package_member(name)
        if member is None:
            return []
        package, relative = member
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
            elif relative in source['directories']:
                result.append({'kind': 'directory'})
        return result
