"""Private device-owned bytes for asset-store.openapi.yaml; no cloud persistence.

Run inside the dedicated music worker, bound to loopback behind its HTTPS tunnel.
The shared signing secret is a separate, ACL-protected file, never the RSA key.
"""
import hashlib
import hmac
import json
import gzip
import http.server
import os
import pathlib
import re
import tempfile
import threading
import time

RETENTION = 7 * 86400
MAX_BYTES = 30 * 1024 * 1024
ASSET_PATH = re.compile(r'/assets/([a-f0-9]{64})/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})')


class AssetStore:
    def __init__(self, root, secret):
        self.root = pathlib.Path(root).absolute()
        if any(p.is_symlink() for p in [self.root, *self.root.parents]):
            raise ValueError('Asset directory must not traverse symlinks')
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.secret = secret.encode()
        if len(self.secret) < 32:
            raise ValueError('Asset signing secret must be at least 32 bytes')
        self.lock = threading.Lock()

    def metadata_path(self, name):
        result = self.root / (name + '.asset.json')
        if result.is_symlink():
            raise ValueError('Asset metadata must not be a symlink')
        return result

    def expiry(self, name):
        try:
            value = json.loads(self.metadata_path(name).read_text())['expires']
            if type(value) is not int:
                raise ValueError('Invalid asset expiry')
            return value
        except FileNotFoundError:
            return None

    def set_expiry(self, name, expires):
        # Used by the stopped-service migration to preserve the original TTL.
        target = self.metadata_path(name)
        fd, temporary = tempfile.mkstemp(prefix='.upload-', dir=self.root)
        try:
            with os.fdopen(fd, 'w') as file:
                json.dump({'expires': int(expires)}, file)
                file.flush()
                os.fsync(file.fileno())
            os.replace(temporary, target)
        finally:
            pathlib.Path(temporary).unlink(missing_ok=True)

    def path(self, name):
        result = self.root / (name + '.asset')
        if result.is_symlink():
            raise ValueError('Asset must not be a symlink')
        return result

    def authorize(self, method, path, headers):
        try:
            timestamp = headers['X-Music-Time']
            nonce = headers['X-Music-Nonce']
            digest = headers['X-Music-Body-SHA256']
            signature = headers['X-Music-Signature']
            if abs(time.time() - int(timestamp)) > 60:
                return False
            if not re.fullmatch(r'[a-f0-9-]{36}', nonce) or not re.fullmatch(r'[a-f0-9]{64}', digest):
                return False
            canonical = '\n'.join([method, path, timestamp, nonce, digest]).encode()
            expected = hmac.new(self.secret, canonical, hashlib.sha256).hexdigest()
            if not hmac.compare_digest(expected, signature):
                return False
            # Exclusive filesystem creation is atomic across processes/restarts.
            claim = self.root / ('.nonce-' + nonce)
            with claim.open('x') as file:
                file.write(str(int(time.time()) + 120))
            os.chmod(claim, 0o600)
            return True
        except (TypeError, ValueError, OSError):
            return False

    def put(self, name, data):
        with self.lock:
            target = self.path(name)
            if target.exists() or self.metadata_path(name).exists():
                return 409
            fd, temp = tempfile.mkstemp(prefix='.upload-', dir=self.root)
            try:
                with os.fdopen(fd, 'wb') as file:
                    file.write(data)
                    file.flush()
                    os.fsync(file.fileno())
                try:
                    os.link(temp, target)
                except FileExistsError:
                    return 409
                self.set_expiry(name, int(time.time()) + RETENTION)
            finally:
                pathlib.Path(temp).unlink(missing_ok=True)
            return 201

    def get(self, name):
        with self.lock:
            expires = self.expiry(name)
            if expires is None or expires <= time.time():
                return None
            try:
                target = self.path(name)
                if target.stat().st_size > MAX_BYTES:
                    raise ValueError('Invalid asset size')
                return target.read_bytes()
            except FileNotFoundError:
                return None

    def delete(self, name):
        with self.lock:
            self.path(name).unlink(missing_ok=True)
            self.metadata_path(name).unlink(missing_ok=True)
            self.gzip_path(name).unlink(missing_ok=True)

    def gzip_path(self, name):
        result = self.root / (name + '.asset.gz')
        if result.is_symlink():
            raise ValueError('Asset compression cache must not be a symlink')
        return result

    def compressed(self, name, data):
        # Immutable assets permit caching compression once, avoiding repeated CPU
        # work on subsequent reads. This cache expires with the original bytes.
        with self.lock:
            target = self.gzip_path(name)
            if target.exists():
                return target.read_bytes()
            packed = gzip.compress(data, compresslevel=1)
            fd, temporary = tempfile.mkstemp(prefix='.upload-', dir=self.root)
            try:
                with os.fdopen(fd, 'wb') as file:
                    file.write(packed)
                os.replace(temporary, target)
            finally:
                pathlib.Path(temporary).unlink(missing_ok=True)
            return packed

    def cleanup(self):
        # Only this dedicated directory; includes files orphaned by interrupted writes.
        with self.lock:
            for file in self.root.iterdir():
                if file.is_symlink() or not file.exists():
                    continue
                if file.name.endswith('.asset'):
                    name = file.name[:-6]
                    expires = self.expiry(name)
                    if (expires is not None and expires <= time.time()) or (expires is None and file.stat().st_mtime < time.time() - RETENTION):
                        file.unlink()
                        self.metadata_path(name).unlink(missing_ok=True)
                        self.gzip_path(name).unlink(missing_ok=True)
                elif file.name.startswith('.upload-') and file.stat().st_mtime < time.time() - 3600:
                    file.unlink()
                elif file.name.startswith('.nonce-') and file.stat().st_mtime < time.time() - 120:
                    file.unlink()
                elif file.name.endswith('.asset.json') and not self.path(file.name[:-11]).exists():
                    if file.stat().st_mtime < time.time() - RETENTION:
                        file.unlink()
                elif file.name.endswith('.asset.gz') and not self.path(file.name[:-9]).exists():
                    file.unlink()


def start_asset_server(config):
    store = AssetStore(config['asset_directory'], pathlib.Path(config['asset_secret_file']).read_text().strip())

    class Handler(http.server.BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(10)

        def log_message(self, *_args):
            pass  # No private asset identifiers or signatures in access logs.

        def respond(self, status, body=b'', encoding=None):
            self.send_response(status)
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Cache-Control', 'private, no-store')
            self.send_header('Content-Length', str(len(body)))
            if encoding:
                self.send_header('Content-Encoding', encoding)
                self.send_header('Vary', 'Accept-Encoding')
            self.end_headers()
            self.wfile.write(body)

        def handle_asset(self):
            match = ASSET_PATH.fullmatch(self.path)
            if not match or not store.authorize(self.command, self.path, self.headers):
                return self.respond(403)
            if self.headers.get('Transfer-Encoding'):
                return self.respond(400)
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if length < 0 or length > MAX_BYTES or (self.command != 'PUT' and length):
                    return self.respond(413)
                body = self.rfile.read(length)
                if len(body) != length or hashlib.sha256(body).hexdigest() != self.headers['X-Music-Body-SHA256']:
                    return self.respond(400)
                name = '-'.join(match.groups())
                if self.command == 'PUT':
                    return self.respond(store.put(name, body))
                if self.command == 'DELETE':
                    store.delete(name)
                    return self.respond(204)
                data = store.get(name)
                if data is not None and len(data) >= 65536 and 'gzip' in self.headers.get('Accept-Encoding', ''):
                    return self.respond(200, store.compressed(name, data), 'gzip')
                return self.respond(404 if data is None else 200, data or b'')
            except (OSError, ValueError):
                return self.respond(503)

        do_GET = do_PUT = do_DELETE = handle_asset

    # No LAN/public listener; the host's existing private HTTPS tunnel terminates TLS.
    server = http.server.HTTPServer(('127.0.0.1', int(config.get('asset_port', 8767))), Handler)
    stop = threading.Event()

    def reap():
        while not stop.is_set():
            try:
                store.cleanup()
            except (OSError, ValueError):
                print('Music asset cleanup failed; will retry', flush=True)
            stop.wait(3600)

    threading.Thread(target=server.serve_forever, daemon=True).start()
    threading.Thread(target=reap, daemon=True).start()
    return server, stop
