"""Read the exact public package ZIP without extraction or application execution."""
import hashlib
import base64
import importlib.util
import io
import json
import os
import pathlib
import re
import stat
import struct
import sys
import zipfile

MAX_FILE = 2147483647
MAX_TOTAL = 17179869184
PREFIX = 'resources/app.asar.unpacked/'
DESKTOP = PREFIX + 'dist-electron/desktop-app/'


def need(value, _category=''):
    if not value:
        raise ValueError('Closed public Windows package ZIP required')


def relative(name):
    need(isinstance(name, str) and 0 < len(name) <= 512 and not re.search(r'[\\:\x00-\x1f\x7f]', name))
    need(all(part and part not in ('.', '..') for part in name.split('/')))


def unique(pairs):
    result = {}
    for key, value in pairs:
        need(key not in result)
        result[key] = value
    return result


def json_bytes(data):
    def nonfinite(_value):
        raise ValueError('Finite JSON required')
    return json.loads(data.decode('utf-8'), object_pairs_hook=unique, parse_constant=nonfinite)


def identity(value):
    return (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns,
            value.st_nlink, getattr(value, 'st_birthtime_ns', None))


def signature(value):
    return identity(value) + (value.st_ctime_ns, value.st_mode,
                              getattr(value, 'st_file_attributes', None))


def main():
    need(len(sys.argv) == 2 and sys.platform == 'win32')
    source = pathlib.Path(sys.argv[1])
    before = source.lstat()
    need(source.is_absolute() and stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and not getattr(before, 'st_file_attributes', 0) & 0x400)
    spec = importlib.util.spec_from_file_location('closed_asar', pathlib.Path(__file__).with_name('asar-closed-inventory.py'))
    closed = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(closed)
    with source.open('rb') as held:
        held_before = os.fstat(held.fileno())
        need(identity(held_before) == identity(before) and stat.S_ISREG(held_before.st_mode) and held_before.st_nlink == 1 and not getattr(held_before, 'st_file_attributes', 0) & 0x400)
        with zipfile.ZipFile(held) as archive:
            entries = archive.infolist()
            need(0 < len(entries) < 40000)
            files, by_name, seen, paths, total, pe_x64 = [], {}, set(), {}, 0, []
            native = {
                'Aglit AI.exe', DESKTOP + 'native/WindowsInputHelper.exe',
                PREFIX + 'dist-electron/runtime/node.exe',
                PREFIX + 'node_modules/cloudflared/bin/cloudflared.exe',
                PREFIX + 'node_modules/better-sqlite3/build/Release/better_sqlite3.node',
                PREFIX + 'node_modules/better-sqlite3/prebuilds/win32-x64.node',
            }
            for entry in entries:
                name = entry.filename[:-1] if entry.is_dir() else entry.filename
                relative(name)
                need(name.casefold() not in seen and not entry.flag_bits & (1 | 0x40 | 0x2000) and entry.compress_type in (0, 8))
                seen.add(name.casefold())
                parts = name.split('/')
                for at in range(1, len(parts) + 1):
                    item = '/'.join(parts[:at])
                    directory = at < len(parts) or entry.is_dir()
                    previous = paths.get(item.casefold())
                    need(previous is None or previous == (item, directory))
                    paths[item.casefold()] = (item, directory)
                kind = (entry.external_attr >> 16) & 0xf000
                need(kind in (0, 0x4000, 0x8000) and not entry.external_attr & 0x400)
                if entry.is_dir():
                    need(entry.file_size == 0 and kind != 0x8000)
                    continue
                need(kind != 0x4000 and 0 <= entry.file_size <= MAX_FILE and len(files) < 20000)
                total += entry.file_size
                need(total <= MAX_TOTAL)
                digest, count = hashlib.sha256(), 0
                with archive.open(entry) as stream:
                    while chunk := stream.read(1048576):
                        count += len(chunk)
                        need(count <= entry.file_size)
                        digest.update(chunk)
                need(count == entry.file_size)
                files.append({'path': name, 'bytes': count, 'sha256': digest.hexdigest()})
                by_name[name] = entry
                if name in native or re.fullmatch(r'resources/app\.asar\.unpacked/node_modules/@openai/codex(?:-win32-x64)?/(?:[A-Za-z0-9._-]+/)*codex\.exe', name) or name.startswith(PREFIX + 'dist-electron/runtime/git/') and name.endswith('.exe'):
                    with archive.open(entry) as stream:
                        dos = stream.read(64)
                        need(len(dos) == 64 and dos[:2] == b'MZ')
                        offset = struct.unpack_from('<I', dos, 60)[0]
                        need(64 <= offset <= entry.file_size - 26)
                        stream.seek(offset)
                        pe = stream.read(26)
                        need(len(pe) == 26 and pe[:4] == b'PE\0\0' and struct.unpack_from('<H', pe, 4)[0] == 0x8664 and struct.unpack_from('<H', pe, 24)[0] == 0x20b)
                    pe_x64.append(name)
            need(len(files) >= 13 and 'resources/app.asar' in by_name)
            info_entry = by_name[DESKTOP + 'build-info.json']
            need(0 < info_entry.file_size <= 1048576)
            info = json_bytes(archive.read(info_entry))
            with archive.open('resources/app.asar') as asar:
                def member_name(name, member_seen):
                    relative(name)
                    need(name.casefold() not in member_seen)
                    member_seen.add(name.casefold())
                    return name
                base, nodes, _header = closed.read_inventory(asar, by_name['resources/app.asar'].file_size, need, member_name, relative, MAX_FILE, 50000)

                def member(name, maximum=134217728):
                    relative(name)
                    node = nodes.get(name)
                    need(node is not None and node['kind'] in ('packed', 'unpacked') and 0 < node['size'] <= maximum)
                    if node['kind'] == 'packed':
                        asar.seek(base + node['offset'])
                        data = asar.read(node['size'])
                    else:
                        entry = by_name[PREFIX + name]
                        need(entry.file_size == node['size'])
                        data = archive.read(entry)
                    need(len(data) == node['size'])
                    reader = closed.MemberReader(io.BytesIO(data), len(data), need)
                    while reader.read(1048576):
                        pass
                    closed.match_integrity(node.get('integrity'), reader.observation(), need)
                    return data

                package = json_bytes(member('package.json', 1048576))
                need(isinstance(package, dict) and isinstance(package.get('main'), str))
                member(package['main'])
                member('node_modules/@openai/codex/bin/codex.js')
                rows = info.get('files')
                need(isinstance(rows, list) and 0 < len(rows) < 50000)
                for row in rows:
                    need(isinstance(row, dict) and set(row) == {'path', 'bytes', 'sha256'} and isinstance(row['path'], str))
                    data = member('dist-electron/desktop-app/' + row['path'])
                    need(len(data) == row['bytes'] and hashlib.sha256(data).hexdigest() == row['sha256'])
                roots = {'index.html', 'dialog-overlay.html', 'interactive-learning.html', 'screen-overlay.html', 'session-overlay.html', 'stream-dock.html'}
                ui = []
                for name in nodes:
                    if name.startswith('dist/') and (name[5:] in roots or re.fullmatch(r'dist/assets/[^/]+\.(?:js|css)', name)):
                        data = member(name)
                        ui.append({'path': 'ui/' + name[5:], 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()})
            fleet = by_name['resources/customer-fleet-public-keys.json']
            need(0 < fleet.file_size <= 262144)
            fleet_bytes = archive.read(fleet)
            def bounded(name, maximum):
                entry = by_name[name]
                need(0 < entry.file_size <= maximum)
                return archive.read(entry)

            chrome = {'receipt': json_bytes(bounded('resources/chrome-extension/packaging-receipt.json', 16384)), 'manifest': json_bytes(bounded('resources/chrome-extension/manifest.json', 16384))}
            git_prefix = PREFIX + 'dist-electron/runtime/git/'
            git = None
            if any(name.startswith(git_prefix) for name in by_name):
                manifest_bytes = bounded(git_prefix + 'portable-git.json', 524288)
                manifest = json_bytes(manifest_bytes)
                need(isinstance(manifest, dict) and isinstance(manifest.get('caPath'), str))
                certificate_paths = {'ucrt64/etc/ssl/cert.pem', manifest['caPath']}
                for name in certificate_paths:
                    relative(name)
                certificates = {name: base64.b64encode(bounded(git_prefix + name, 2097152)).decode('ascii') for name in certificate_paths if git_prefix + name in by_name}
                git = {'manifest': manifest, 'manifestSha256': hashlib.sha256(manifest_bytes).hexdigest(), 'certificates': certificates}
            result = {'files': files, 'info': info, 'package': {'name': package.get('name'), 'main': package['main'], 'version': package.get('version')}, 'ui': ui, 'peX64': pe_x64, 'fleetSha256': hashlib.sha256(fleet_bytes).hexdigest(), 'chrome': chrome, 'git': git}
        held_after, path_after = os.fstat(held.fileno()), source.lstat()
        need(signature(held_before) == signature(held_after) and signature(before) == signature(path_after) and identity(held_after) == identity(path_after))
    output = json.dumps(result, separators=(',', ':'))
    need(len(output.encode('utf-8')) <= 8 * 1024**2)
    print(output)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('Closed public Windows package ZIP inspection failed', file=sys.stderr)
        raise SystemExit(1)
