"""One pinned official Mac ARM64 connector, including its original signature padding."""
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import tarfile
import tempfile
import time
import urllib.request
from urllib.parse import urlsplit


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
        'vendor': 'cloudflare', 'version': '2025.8.1',
        'url': 'https://github.com/cloudflare/cloudflared/releases/download/2025.8.1/cloudflared-darwin-arm64.tgz',
        'bytes': 19377433,
        'sha256': '2802da687e731e35bbf0edc86645ae6618135f0334c488dd7e0366c7f59ab1ed'})
    require(value['file'] == {
        'format': 'macho', 'sourcePath': 'cloudflared',
        'paths': ['Aglit AI.app/Contents/Resources/app.asar.unpacked/node_modules/cloudflared/bin/cloudflared'],
        'cpu': 0x100000c, 'subtype': 0, 'machoKind': 2,
        'originalBytes': 39528688,
        'originalSha256': '8d8a7a2c0114ae357919aeaf6f937244059202590d4f5e5f2c98bc10750c9344',
        'codePrefixSha256': '7679205e6e0ba688ce04b21e3971a757d7cd80fb11c8d3e681fcacb9f0b5b069',
        'codePrefixBytes': 39203984})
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


@lru_cache(maxsize=1)
def signature():
    source, row = packet()['source'], packet()['file']
    deadline = time.monotonic() + 180
    request = urllib.request.Request(source['url'], headers={'User-Agent': 'aglit-release-connector-inspector'})
    with tempfile.TemporaryFile() as saved:
        digest, size = hashlib.sha256(), 0
        with urllib.request.build_opener(PublicRedirect(deadline)).open(request, timeout=30) as response:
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
