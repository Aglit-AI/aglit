"""Closed ASAR metadata and byte coverage. No payload execution or privacy exemptions."""
import hashlib
import json
import posixpath
import re
import struct

BLOCK_SIZE = 4 * 1024**2
EMPTY_SHA256 = hashlib.sha256(b'').hexdigest()


def integrity(entry, need, maximum):
    value = entry.get('integrity')
    if value is None:
        need('integrity' not in entry, 'asar-integrity')
        return None
    need(type(value) is dict and set(value) == {'algorithm', 'hash', 'blockSize', 'blocks'}, 'asar-integrity')
    need(value['algorithm'] == 'SHA256' and type(value['blockSize']) is int and value['blockSize'] == BLOCK_SIZE, 'asar-integrity')
    need(type(value['hash']) is str and re.fullmatch('[a-f0-9]{64}', value['hash']), 'asar-integrity')
    blocks = value['blocks']
    size = entry['size']
    normal_count = max(1, (size + BLOCK_SIZE - 1) // BLOCK_SIZE)
    # asar3.4's streaming writer adds an empty trailing block at an exact block
    # boundary; asar4.3 does not. Both are closed, source-owned producer shapes.
    old_count = size // BLOCK_SIZE + 1
    need(type(blocks) is list and len(blocks) in {normal_count, old_count} and
         len(blocks) <= maximum // BLOCK_SIZE + 1 and
         all(type(block) is str and re.fullmatch('[a-f0-9]{64}', block) for block in blocks), 'asar-integrity')
    if len(blocks) > normal_count:
        need(blocks[-1] == EMPTY_SHA256, 'asar-integrity')
    return value


class MemberReader:
    """Record the same sequential bytes consumed by the existing privacy scan."""
    def __init__(self, stream, length, need):
        self.stream, self.length, self.need = stream, length, need
        self.seen, self.in_block = 0, 0
        self.hash, self.block = hashlib.sha256(), hashlib.sha256()
        self.blocks = []

    def read(self, size=-1):
        data = self.stream.read(size)
        self.seen += len(data)
        self.need(self.seen <= self.length, 'asar-member-size')
        self.hash.update(data)
        view, at = memoryview(data), 0
        while at < len(view):
            end = min(len(view), at + BLOCK_SIZE - self.in_block)
            self.block.update(view[at:end])
            self.in_block += end - at
            at = end
            if self.in_block == BLOCK_SIZE:
                self.blocks.append(self.block.hexdigest())
                self.block, self.in_block = hashlib.sha256(), 0
        return data

    def observation(self):
        self.need(self.seen == self.length, 'asar-member-size')
        blocks = self.blocks + ([self.block.hexdigest()] if self.in_block or not self.blocks else [])
        return {'kind': 'file', 'size': self.seen, 'sha256': self.hash.hexdigest(), 'blocks': blocks}


def match_integrity(expected, actual, need):
    if expected is None:
        return
    blocks = actual['blocks']
    need(expected['hash'] == actual['sha256'] and
         (expected['blocks'] == blocks or
          actual['size'] > 0 and actual['size'] % BLOCK_SIZE == 0 and
          expected['blocks'] == blocks + [EMPTY_SHA256]), 'asar-integrity-mismatch')


def read_inventory(stream, length, need, member_name, public_path, maximum, entry_limit):
    stream.seek(0)
    prefix = stream.read(16)
    need(len(prefix) == 16, 'asar-header')
    size_length, header_size, payload_size, json_size = struct.unpack('<IIII', prefix)
    aligned = (json_size + 3) // 4 * 4
    need(size_length == 4 and 8 <= header_size <= 32 * 1024**2 and
         payload_size == 4 + aligned and header_size == 4 + payload_size and
         0 < json_size <= header_size - 8 and 8 + header_size <= length, 'asar-header')
    raw, padding = stream.read(json_size), stream.read(aligned - json_size)
    need(len(raw) == json_size and padding == bytes(aligned - json_size), 'asar-header')

    def unique(pairs):
        value = {}
        for key, item in pairs:
            need(key not in value, 'asar-header-duplicate-field')
            value[key] = item
        return value

    def invalid_constant(_value):
        need(False, 'asar-header')

    try:
        header = json.loads(raw.decode('utf-8'), object_pairs_hook=unique, parse_constant=invalid_constant)
    except (ValueError, UnicodeError, RecursionError):
        need(False, 'asar-header')
    need(type(header) is dict and set(header) == {'files'}, 'asar-header')
    nodes, seen, ranges = {}, set(), {}
    base = 8 + header_size

    def visit(files, parent='', unpacked=False, level=0):
        need(type(files) is dict and level <= 128, 'asar-header')
        for leaf, entry in files.items():
            need(type(leaf) is str and '/' not in leaf and type(entry) is dict, 'asar-header')
            name = member_name(parent + leaf, seen)
            need(len(nodes) < entry_limit, 'asar-header')
            keys = set(entry)
            if 'unpacked' in entry:
                need(entry['unpacked'] is True, 'asar-header')
            if 'executable' in entry:
                need(type(entry['executable']) is bool, 'asar-header')
            if 'files' in entry:
                need(keys <= {'files', 'unpacked'}, 'asar-header')
                nodes[name] = {'kind': 'directory'}
                visit(entry['files'], name + '/', unpacked or entry.get('unpacked', False), level + 1)
                continue
            if 'link' in entry:
                need(keys <= {'link', 'unpacked'} and type(entry['link']) is str, 'asar-link')
                public_path(entry['link'])
                need(posixpath.normpath(entry['link']) == entry['link'], 'asar-link')
                nodes[name] = {'kind': 'link', 'target': entry['link'], 'unpacked': entry.get('unpacked', False)}
                need(not unpacked or nodes[name]['unpacked'], 'asar-unpacked')
                continue
            size = entry.get('size')
            need(type(size) is int and 0 <= size <= maximum, 'asar-entry')
            proof = integrity(entry, need, maximum)
            if entry.get('unpacked') is True:
                need(keys <= {'size', 'unpacked', 'executable', 'integrity'}, 'asar-unpacked')
                nodes[name] = {'kind': 'unpacked', 'size': size, 'integrity': proof}
                continue
            need(not unpacked and keys <= {'size', 'offset', 'executable', 'integrity'}, 'asar-entry')
            offset = entry.get('offset')
            need(type(offset) is str and re.fullmatch(r'(?:0|[1-9][0-9]{0,19})', offset), 'asar-entry')
            offset = int(offset)
            need(0 <= offset <= length - base and offset + size <= length - base, 'asar-entry')
            nodes[name] = {'kind': 'packed', 'size': size, 'offset': offset, 'integrity': proof}
            if size:
                key = (offset, size)
                if key in ranges:
                    need(ranges[key] == proof, 'asar-alias-integrity')
                else:
                    ranges[key] = proof

    visit(header['files'])
    end, boundaries = 0, {0}
    for offset, size in sorted(ranges):
        need(offset == end, 'asar-payload-coverage')
        end = offset + size
        boundaries.add(end)
    need(base + end == length, 'asar-payload-coverage')
    for node in nodes.values():
        if node['kind'] == 'packed' and not node['size']:
            need(node['offset'] in boundaries, 'asar-empty-offset')

    def resolve(name):
        visited = set()
        for _ in range(41):
            need(name not in visited, 'asar-link-cycle')
            visited.add(name)
            parts = name.split('/')
            changed = False
            for at in range(1, len(parts) + 1):
                prefix = '/'.join(parts[:at])
                need(prefix in nodes, 'asar-link-missing')
                item = nodes[prefix]
                if item['kind'] == 'link':
                    name = '/'.join([item['target'], *parts[at:]])
                    public_path(name)
                    changed = True
                    break
                need(at == len(parts) or item['kind'] == 'directory', 'asar-link-kind')
            if not changed:
                return name
        need(False, 'asar-link-cycle')

    for name, node in nodes.items():
        if node['kind'] == 'link':
            node['resolved'] = resolve(name)
    return base, nodes, hashlib.sha256(raw).hexdigest()


def verify_unpacked(archives, physical, need):
    observations = []
    for archive, nodes, header_sha256 in archives:
        prefix = archive + '.unpacked/'
        observation = {'archivePathSha256': hashlib.sha256(archive.encode('utf-8')).hexdigest(),
                       'headerSha256': header_sha256, 'files': 0, 'actualBytes': 0,
                       'preSignSizeMismatches': 0, 'preSignHashMismatches': 0,
                       'preSignBlockMismatches': 0}
        for name, node in nodes.items():
            if node['kind'] == 'unpacked':
                actual = physical.get(prefix + name)
                need(actual is not None and actual['kind'] == 'file', 'asar-unpacked-mapping')
                # Signing/sealing changes real unpacked native files after ASAR
                # creation. Header values remain closed pre-sign metadata, not
                # authority for their final size/hash/provenance. The actual
                # outer inventory is independently fully scanned and hashed.
                observation['files'] += 1
                observation['actualBytes'] += actual['size']
                observation['preSignSizeMismatches'] += actual['size'] != node['size']
                expected = node['integrity']
                if expected is not None:
                    observation['preSignHashMismatches'] += expected['hash'] != actual['sha256']
                    blocks = actual['blocks']
                    old_blocks = blocks + [EMPTY_SHA256] if actual['size'] > 0 and actual['size'] % BLOCK_SIZE == 0 else blocks
                    observation['preSignBlockMismatches'] += expected['blocks'] not in (blocks, old_blocks)
            elif node['kind'] == 'link' and node['unpacked']:
                actual = physical.get(prefix + name)
                need(actual is not None and actual['kind'] == 'link', 'asar-unpacked-link')
                resolved = posixpath.normpath(posixpath.join(posixpath.dirname(prefix + name), actual['target']))
                need(resolved == prefix + node['target'], 'asar-unpacked-link')
                target = physical.get(prefix + node['resolved'])
                need(target is not None, 'asar-unpacked-link')
        observations.append(observation)
    return observations
