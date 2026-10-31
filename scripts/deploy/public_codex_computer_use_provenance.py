"""Admit only the unchanged, source-pinned OpenAI computer-use bundle.

The aggregate is the same sorted inventory digest checked before and after
native signing. Every file, directory, permission and byte participates. No
path-wide exception applies to a bundle that fails this proof.
"""
import hashlib
import json
from pathlib import Path
import stat

SOURCE_PATH = 'packages/desktop-app/scripts/utils/codex-computer-use-release.json'
RELATIVE = 'Contents/Resources/codex-computer-use/Codex Computer Use.app'
PREFIX = 'Aglit AI.app/' + RELATIVE + '/'
PIN = {'version': '26.1022.1001641', 'bundleSha256':
       '8bb82ef33b0b1de8535e1c8b97b55187057e1e30081f08f10e7e4492193ebe2b'}
MAX_ENTRIES = 4096
MAX_BYTES = 256 * 1024**2


def need(value):
    if not value:
        raise ValueError('public-codex-computer-use-proof-unavailable')


def prove(rows, files, pin):
    need(type(pin) is bytes and 0 < len(pin) <= 4096 and json.loads(pin) == PIN)
    need(0 < len(rows) <= MAX_ENTRIES and sum(item[0] for item in files.values()) <= MAX_BYTES)
    names = [row[1] for row in rows]
    need(len(names) == len(set(names)))
    directories = {row[1] for row in rows if row[0] == 'directory'}
    for name in names:
        need(name and not name.startswith('/') and '\\' not in name and
             all(part not in ('', '.', '..') for part in name.split('/')))
        parent = name.rpartition('/')[0]
        need(not parent or parent in directories)
    digest = hashlib.sha256()
    for row in sorted(rows, key=lambda row: tuple(row[1].split('/'))):
        digest.update((json.dumps(row, separators=(',', ':'), ensure_ascii=False) + '\n').encode())
    need(digest.hexdigest() == PIN['bundleSha256'])
    return files


def zip_files(archive, pin):
    entries = [entry for entry in archive.infolist()
               if entry.filename.startswith(PREFIX) and entry.filename != PREFIX]
    if not entries:
        need(not any(entry.filename.rstrip('/') == PREFIX.rstrip('/') for entry in archive.infolist()))
        return {}
    need(len(entries) <= MAX_ENTRIES and sum(entry.file_size for entry in entries) <= MAX_BYTES)
    rows, files = [], {}
    for entry in entries:
        name, mode = entry.filename[len(PREFIX):].rstrip('/'), entry.external_attr >> 16
        need(not entry.flag_bits & 1)
        if entry.is_dir():
            need(stat.S_ISDIR(mode))
            rows.append(['directory', name, mode & 0o777])
        else:
            need(stat.S_ISREG(mode))
            digest, length = hashlib.sha256(), 0
            with archive.open(entry) as stream:
                while chunk := stream.read(1024 * 1024):
                    length += len(chunk)
                    need(length <= entry.file_size)
                    digest.update(chunk)
            need(length == entry.file_size)
            rows.append(['file', name, mode & 0o777, length, digest.hexdigest()])
            files[entry.filename] = (length, digest.hexdigest())
    return prove(rows, files, pin)


def directory_files(root, prefix, pin):
    if prefix != 'Aglit AI.app/':
        return {}
    bundle = Path(root) / RELATIVE
    if not bundle.exists() and not bundle.is_symlink():
        return {}
    need(bundle.is_dir() and not bundle.is_symlink() and bundle.resolve() == Path(root).resolve() / RELATIVE)
    rows, files = [], {}
    total = 0

    def visit(directory):
        nonlocal total
        for file in sorted(directory.iterdir()):
            before = file.lstat()
            name = file.relative_to(bundle).as_posix()
            need(len(rows) < MAX_ENTRIES and not file.is_symlink())
            if stat.S_ISDIR(before.st_mode):
                rows.append(['directory', name, before.st_mode & 0o777])
                visit(file)
            else:
                need(stat.S_ISREG(before.st_mode) and before.st_nlink == 1)
                total += before.st_size
                need(total <= MAX_BYTES)
                digest = hashlib.sha256()
                with file.open('rb') as stream:
                    while chunk := stream.read(1024 * 1024):
                        digest.update(chunk)
                after = file.lstat()
                need((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns, before.st_mode)
                     == (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns, after.st_mode))
                rows.append(['file', name, before.st_mode & 0o777, before.st_size, digest.hexdigest()])
                files[PREFIX + name] = (before.st_size, digest.hexdigest())
    visit(bundle)
    return prove(rows, files, pin)
