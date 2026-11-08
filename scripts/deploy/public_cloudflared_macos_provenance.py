"""One pinned official Mac ARM64 connector, including its original signature padding."""
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import tarfile
import tempfile
import time
import urllib.request
import urllib.error
from urllib.parse import urlsplit, quote, unquote


def require(value):
    if not value:
        raise ValueError('public-cloudflared-proof-unavailable')


@lru_cache(maxsize=1)
def packet():
    def unique(pairs):
        value = {}
        for key, item in pairs:
            require(key not in value)
            value[key] = item
        return value
    raw = Path(__file__).with_name('public-cloudflared-macos-provenance.json').read_bytes()
    require(0 < len(raw) <= 4096)
    value = json.loads(raw, object_pairs_hook=unique)
    require(type(value) is dict and set(value) == {'kind', 'platform', 'source', 'file'} and
            value['kind'] == 'aglit-public-cloudflared-macos-v1' and value['platform'] == 'mac')
    require(value['source'] == {
        'vendor': 'cloudflare', 'version': '2026.10.4',
        'url': 'https://github.com/cloudflare/cloudflared/releases/download/2026.10.4/cloudflared-darwin-arm64.tgz',
        'bytes': 19834425,
        'sha256': '68b6bc4080ac1330234db2a9002d07f98b000537a1bd531a687b660d4160fa7f'})
    require(value['file'] == {
        'format': 'macho', 'sourcePath': 'cloudflared',
        'paths': ['Aglit AI.app/Contents/Resources/app.asar.unpacked/node_modules/cloudflared/bin/cloudflared'],
        'cpu': 0x100000c, 'subtype': 0, 'machoKind': 2,
        'originalBytes': 39485008,
        'originalSha256': '49e7963072b2ca83fb44c09f4d4a7cda52d390c0c9c6f55bac83454a5bc43910',
        'codePrefixSha256': '9dc02f5dd4dce2ac0ade990c301b0fb15a4c98ec9ecb0fbdddb0d14d41498fc0',
        'codePrefixBytes': 39160656})
    require(type(value['file']['subtype']) is int)
    return value


def records():
    row = {**packet()['file'], 'sourceVendor': 'cloudflare'}
    return {name: row for name in row['paths']}


class PublicRedirect(urllib.request.HTTPRedirectHandler):
    def __init__(self, deadline):
        self.deadline, self.redirects = deadline, 0

    def redirect_request(self, request, response, code, message, headers, url):
        self.redirects += 1
        parsed = urlsplit(url)
        require(self.redirects <= 5 and time.monotonic() < self.deadline and
                parsed.scheme == 'https' and parsed.hostname in
                {'github.com', 'release-assets.githubusercontent.com'} and
                not parsed.username and not parsed.password)
        return super().redirect_request(request, response, code, message, headers, url)


def open_public_release(request, deadline):
    """Use GitHub's official asset API only for a transient release-router failure."""
    parsed = urlsplit(request.full_url)
    parts = parsed.path.split('/')
    require(parsed.scheme == 'https' and parsed.hostname == 'github.com' and
            parsed.port in (None, 443) and not any((parsed.username, parsed.password,
            parsed.query, parsed.fragment)) and len(parts) == 7 and
            tuple(parts[1:3]) in {('electron', 'electron'), ('cloudflare', 'cloudflared')} and
            parts[3:5] == ['releases', 'download'] and parts[5] and parts[6])
    opener = urllib.request.build_opener(PublicRedirect(deadline))
    def get(value):
        remaining = deadline - time.monotonic()
        require(remaining > 0)
        return opener.open(value, timeout=min(30, remaining))
    try:
        return get(request)
    except urllib.error.HTTPError as error:
        if error.code not in {429, 500, 502, 503, 504}:
            raise
        error.close()
    repository = '/'.join(parts[1:3])
    endpoint = 'https://api.github.com/repos/' + repository + '/releases/'
    headers = {'User-Agent': 'aglit-release-vendor-inspector', 'Accept': 'application/vnd.github+json'}
    with get(urllib.request.Request(endpoint + 'tags/' + quote(unquote(parts[5]), safe=''), headers=headers)) as response:
        metadata = response.read(1024**2 + 1)
    require(len(metadata) <= 1024**2 and time.monotonic() < deadline)
    assets = json.loads(metadata).get('assets')
    require(type(assets) is list)
    matches = [item for item in assets if type(item) is dict and item.get('name') == unquote(parts[6])]
    require(len(matches) == 1)
    asset = matches[0]
    require(type(asset.get('id')) is int and asset['id'] > 0 and
            asset.get('browser_download_url') == request.full_url and
            type(asset.get('size')) is int and 0 < asset['size'] <= 512 * 1024**2)
    response = get(urllib.request.Request(endpoint + 'assets/' + str(asset['id']),
        headers={**headers, 'Accept': 'application/octet-stream'}))
    final = urlsplit(response.geturl())
    try:
        require(final.scheme == 'https' and final.hostname in
                {'api.github.com', 'release-assets.githubusercontent.com'} and
                not final.username and not final.password and
                (response.headers.get('Content-Length') is None or
                 int(response.headers['Content-Length']) == asset['size']))
    except Exception:
        response.close()
        raise
    # The original caller still checks the pinned archive and extracted binary.
    return response


@lru_cache(maxsize=1)
def signature():
    source, row = packet()['source'], packet()['file']
    deadline = time.monotonic() + 180
    request = urllib.request.Request(source['url'], headers={'User-Agent': 'aglit-release-connector-inspector'})
    with tempfile.TemporaryFile() as saved:
        digest, size = hashlib.sha256(), 0
        with open_public_release(request, deadline) as response:
            while chunk := response.read(1024 * 1024):
                size += len(chunk)
                require(size <= source['bytes'] and time.monotonic() < deadline)
                digest.update(chunk)
                saved.write(chunk)
        require(size == source['bytes'] and digest.hexdigest() == source['sha256'])
        saved.seek(0)
        result, count = None, 0
        with tarfile.open(fileobj=saved, mode='r|gz') as archive:
            for entry in archive:
                count += 1
                require(count == 1 and entry.name == row['sourcePath'] and entry.isfile() and
                        entry.size == row['originalBytes'] and time.monotonic() < deadline)
                body = archive.extractfile(entry)
                require(body is not None)
                digest, size, tail = hashlib.sha256(), 0, []
                with body:
                    while chunk := body.read(1024 * 1024):
                        require(size + len(chunk) <= entry.size and time.monotonic() < deadline)
                        digest.update(chunk)
                        begin = max(0, row['codePrefixBytes'] - size)
                        if begin < len(chunk):
                            tail.append(chunk[begin:])
                        size += len(chunk)
                require(size == entry.size and digest.hexdigest() == row['originalSha256'])
                result = b''.join(tail)
        require(count == 1 and result is not None and
                len(result) == row['originalBytes'] - row['codePrefixBytes'])
        return result
