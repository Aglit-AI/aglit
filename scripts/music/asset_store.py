"""Private device-owned bytes for asset-store.openapi.yaml; no cloud persistence.

Run inside the dedicated music worker, bound to loopback behind its HTTPS tunnel.
The shared signing secret is a separate, ACL-protected file, never the RSA key.
"""
import hashlib
import hmac
import http.server
import os
import pathlib
import re
import sqlite3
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
        self.db_path = self.root / 'assets.sqlite'
        if self.db_path.is_symlink():
            raise ValueError('Asset index must not be a symlink')
        self.lock = threading.Lock()
        with self.db() as db:
            db.execute('CREATE TABLE IF NOT EXISTS assets (name TEXT PRIMARY KEY, expires INTEGER NOT NULL)')
            db.execute('CREATE INDEX IF NOT EXISTS asset_expiry ON assets(expires)')
            db.execute('CREATE TABLE IF NOT EXISTS nonces (id TEXT PRIMARY KEY, expires INTEGER NOT NULL)')
        os.chmod(self.db_path, 0o600)

    def db(self):
        return sqlite3.connect(self.db_path)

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
            with self.db() as db:
                db.execute('DELETE FROM nonces WHERE expires < ?', (int(time.time()),))
                db.execute('INSERT INTO nonces VALUES (?, ?)', (nonce, int(time.time()) + 120))
            return True
        except (TypeError, ValueError, sqlite3.IntegrityError):
            return False

    def put(self, name, data):
        with self.lock, self.db() as db:
            target = self.path(name)
            if target.exists() or db.execute('SELECT 1 FROM assets WHERE name=?', (name,)).fetchone():
                return 409
            fd, temp = tempfile.mkstemp(prefix='.upload-', dir=self.root)
            try:
                with os.fdopen(fd, 'wb') as file:
                    file.write(data)
                    file.flush()
                    os.fsync(file.fileno())
                os.replace(temp, target)
                db.execute('INSERT INTO assets VALUES (?, ?)', (name, int(time.time()) + RETENTION))
            finally:
                pathlib.Path(temp).unlink(missing_ok=True)
            return 201

    def get(self, name):
        with self.lock, self.db() as db:
            row = db.execute('SELECT expires FROM assets WHERE name=?', (name,)).fetchone()
            if not row or row[0] <= time.time():
                return None
            try:
                target = self.path(name)
                if target.stat().st_size > MAX_BYTES:
                    raise ValueError('Invalid asset size')
                return target.read_bytes()
            except FileNotFoundError:
                return None

    def delete(self, name):
        with self.lock, self.db() as db:
            self.path(name).unlink(missing_ok=True)
            db.execute('DELETE FROM assets WHERE name=?', (name,))

    def cleanup(self):
        # Only this dedicated directory; includes files orphaned by interrupted writes.
        with self.lock, self.db() as db:
            for file in self.root.iterdir():
                if file.is_symlink():
                    continue
                if file.name.endswith('.asset'):
                    name = file.name[:-6]
                    row = db.execute('SELECT expires FROM assets WHERE name=?', (name,)).fetchone()
                    if (row and row[0] <= time.time()) or (not row and file.stat().st_mtime < time.time() - RETENTION):
                        file.unlink()
                        db.execute('DELETE FROM assets WHERE name=?', (name,))
                elif file.name.startswith('.upload-') and file.stat().st_mtime < time.time() - 3600:
                    file.unlink()
            db.execute('DELETE FROM assets WHERE expires <= ?', (int(time.time()),))
            db.execute('DELETE FROM nonces WHERE expires < ?', (int(time.time()),))


def start_asset_server(config):
    store = AssetStore(config['asset_directory'], pathlib.Path(config['asset_secret_file']).read_text().strip())

    class Handler(http.server.BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(10)

        def log_message(self, *_args):
            pass  # No private asset identifiers or signatures in access logs.

        def respond(self, status, body=b''):
            self.send_response(status)
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Cache-Control', 'private, no-store')
            self.send_header('Content-Length', str(len(body)))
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
                return self.respond(404 if data is None else 200, data or b'')
            except (OSError, ValueError, sqlite3.Error):
                return self.respond(503)

        do_GET = do_PUT = do_DELETE = handle_asset

    # No LAN/public listener; the host's existing private HTTPS tunnel terminates TLS.
    server = http.server.HTTPServer(('127.0.0.1', int(config.get('asset_port', 8767))), Handler)
    stop = threading.Event()

    def reap():
        while not stop.is_set():
            try:
                store.cleanup()
            except (OSError, sqlite3.Error):
                print('Music asset cleanup failed; will retry', flush=True)
            stop.wait(3600)

    threading.Thread(target=server.serve_forever, daemon=True).start()
    threading.Thread(target=reap, daemon=True).start()
    return server, stop
