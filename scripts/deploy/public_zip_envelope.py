"""Close the supported public ZIP envelope before its independent privacy scan.

This admits structure, never public provenance or private-content exceptions.
The caller retains the original seekable byte custody. No files are extracted.
Record layouts follow PKWARE APPNOTE 6.3.10 sections 4.3, 4.5 and 4.6:
https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT
"""
import struct
import zipfile
import zlib


MAX_FILE = 2 * 1024**3
MAX_TOTAL = 16 * 1024**3
MAX_ENTRIES = 150000
MAX_METADATA = 64 * 1024**2
CHUNK = 1024**2
U32 = 0xffffffff
LOCAL = struct.Struct('<4s5H3I2H')
CENTRAL = struct.Struct('<4s6H3I5H2I')
END = struct.Struct('<4s4H2IH')
ZIP64_END = struct.Struct('<4sQ2H2I4Q')
ZIP64_LOCATOR = struct.Struct('<4sIQI')


def _read(stream, offset, size, length, need):
    need(0 <= offset <= length and 0 <= size <= MAX_METADATA and
         offset + size <= length, 'zip-envelope-bounds')
    stream.seek(offset)
    body = stream.read(size)
    need(len(body) == size, 'zip-envelope-bounds')
    return body


def _extras(body, requests, raw_name, central, need, inspect_metadata):
    """Only size/offset integers, timestamps, Unix IDs and identical names."""
    at, seen, values, metadata = 0, set(), {}, {}
    while at < len(body):
        start = at
        need(at + 4 <= len(body), 'zip-envelope-metadata')
        tag, size = struct.unpack_from('<HH', body, at)
        at += 4
        need(tag not in seen and at + size <= len(body), 'zip-envelope-metadata')
        seen.add(tag)
        value = body[at:at + size]
        at += size
        if tag == 0x0001:
            need(requests and size == sum(width for _, width in requests),
                 'zip-envelope-zip64')
            cursor = 0
            for key, width in requests:
                values[key] = int.from_bytes(value[cursor:cursor + width], 'little')
                cursor += width
        elif tag == 0x5455:
            need(size >= 1 and value[0] & ~7 == 0, 'zip-envelope-metadata')
            flags = value[0]
            keys = ['mtime'] if central else ['mtime', 'atime', 'ctime']
            present = [key for bit, key in enumerate(keys) if flags & (1 << bit)]
            need(size == 1 + 4 * len(present), 'zip-envelope-metadata')
            for index, key in enumerate(present):
                metadata['unix.' + key] = value[1 + index * 4:5 + index * 4]
        elif tag == 0x7875:
            need(size >= 5 and value[0] == 1 and 1 <= value[1] <= 4,
                 'zip-envelope-metadata')
            uid_end = 2 + value[1]
            need(uid_end < size and 1 <= value[uid_end] <= 4 and
                 uid_end + 1 + value[uid_end] == size, 'zip-envelope-metadata')
            metadata['unix.uid'] = int.from_bytes(value[2:uid_end], 'little')
            metadata['unix.gid'] = int.from_bytes(value[uid_end + 1:], 'little')
        elif tag == 0x5855:
            need(size in ((8,) if central else (8, 12)), 'zip-envelope-metadata')
            metadata['unix.atime'], metadata['unix.mtime'] = value[:4], value[4:8]
            if size == 12:
                metadata['unix.uid'], metadata['unix.gid'] = struct.unpack('<HH', value[8:])
        elif tag == 0x000a:
            # Only the defined NTFS time attribute; no opaque additional tags.
            need(size == 32 and value[:4] == b'\0' * 4 and
                 value[4:8] == b'\x01\x00\x18\x00', 'zip-envelope-metadata')
            metadata['ntfs.times'] = value[8:]
        elif tag == 0x7075:
            need(size > 5 and value[0] == 1 and
                 int.from_bytes(value[1:5], 'little') == zlib.crc32(raw_name) & U32,
                 'zip-envelope-metadata')
            # A Unicode extra grants no alternate hidden path or comment.
            metadata['unicode.path'] = value[5:].decode('utf-8')
        else:
            need(False, 'zip-envelope-metadata')
        # The Unicode path is constrained to the canonical logical name below;
        # that name keeps the caller's existing path/public-source admission.
        # Every free field, including all time/ID bytes, is independently scanned.
        inspect_metadata(body[start:start + 9] if tag == 0x7075 else body[start:at])
    need(not requests or 0x0001 in seen, 'zip-envelope-zip64')
    return values, metadata, 0x0001 in seen


def _directory(stream, length, max_entries, need, inspect_metadata):
    end_at = length - END.size
    raw = _read(stream, end_at, END.size, length, need)
    inspect_metadata(raw)
    end = END.unpack(raw)
    need(end[0] == b'PK\x05\x06' and end[1:3] == (0, 0) and
         end[3] == end[4] and end[7] == 0, 'zip-envelope-end')
    count, size, offset = end[4], end[5], end[6]
    directory_end = end_at
    locator_at = end_at - ZIP64_LOCATOR.size
    locator_signature = _read(stream, locator_at, 4, length, need) if locator_at >= 0 else b''
    required = count == 0xffff or size == U32 or offset == U32
    if locator_signature == b'PK\x06\x07':
        raw = _read(stream, locator_at, ZIP64_LOCATOR.size, length, need)
        inspect_metadata(raw)
        locator = ZIP64_LOCATOR.unpack(raw)
        directory_end = locator_at - ZIP64_END.size
        need(locator[1] == 0 and locator[2] == directory_end and locator[3] == 1,
             'zip-envelope-zip64')
        raw = _read(stream, directory_end, ZIP64_END.size, length, need)
        inspect_metadata(raw)
        value = ZIP64_END.unpack(raw)
        need(value[0] == b'PK\x06\x06' and value[1] == 44 and value[3] == 45 and
             value[4:6] == (0, 0) and value[6] == value[7], 'zip-envelope-zip64')
        need((count == 0xffff or count == value[7]) and
             (size == U32 or size == value[8]) and
             (offset == U32 or offset == value[9]), 'zip-envelope-zip64')
        count, size, offset = value[7:10]
    else:
        need(not required, 'zip-envelope-zip64')
    need(0 < count <= max_entries and 0 < size <= MAX_METADATA and
         offset + size == directory_end, 'zip-envelope-directory')
    return count, size, offset


def _central(stream, length, count, size, offset, max_file, max_total, need, inspect_metadata):
    at, rows, names, expanded, compressed = offset, [], set(), 0, 0
    for _ in range(count):
        raw = _read(stream, at, CENTRAL.size, length, need)
        inspect_metadata(raw)
        header = CENTRAL.unpack(raw)
        (signature, made, version, flags, method, mtime, mdate, crc, packed, plain,
         name_size, extra_size, comment_size, disk, internal, external, local) = header
        need(signature == b'PK\x01\x02' and version in (10, 20, 45) and
             flags & ~0x080e == 0 and method in (0, 8) and
             (method == 8 or flags & 6 == 0) and internal & ~1 == 0 and
             0 < name_size <= 2048 and extra_size <= 4096 and comment_size == 0,
             'zip-envelope-header')
        need(not (method == 8 or flags & 8) or version >= 20,
             'zip-envelope-header')
        need(at + CENTRAL.size + name_size + extra_size <= offset + size,
             'zip-envelope-directory')
        raw_name = _read(stream, at + CENTRAL.size, name_size, length, need)
        name = raw_name.decode('utf-8' if flags & 0x0800 else 'cp437')
        need('\0' not in name and name.casefold() not in names, 'zip-envelope-name')
        names.add(name.casefold())
        extra = _read(stream, at + CENTRAL.size + name_size, extra_size, length, need)
        requests = [(key, width) for key, width, value, sentinel in (
            ('size', 8, plain, U32), ('compressed', 8, packed, U32),
            ('offset', 8, local, U32), ('disk', 4, disk, 0xffff)) if value == sentinel]
        values, metadata, zip64 = _extras(extra, requests, raw_name, True, need, inspect_metadata)
        plain, packed = values.get('size', plain), values.get('compressed', packed)
        local, disk = values.get('offset', local), values.get('disk', disk)
        need(not zip64 or version == 45, 'zip-envelope-zip64')
        need(disk == 0 and 0 <= plain <= max_file and 0 <= packed <= max_file and
             (method != 0 or packed == plain), 'zip-envelope-budget')
        need(plain != 0 or crc == 0, 'zip-envelope-header')
        need('unicode.path' not in metadata or metadata['unicode.path'] == name,
             'zip-envelope-name')
        if name.endswith('/'):
            need(plain == packed == crc == 0 and method == 0, 'zip-envelope-directory-data')
        expanded += plain
        compressed += packed
        need(expanded <= max_total and compressed <= max_total, 'zip-envelope-budget')
        rows.append(dict(name=name, raw_name=raw_name, extra=extra, metadata=metadata,
                         made=made, version=version, flags=flags, method=method,
                         mtime=mtime, mdate=mdate, crc=crc, compressed=packed, size=plain,
                         offset=local, internal=internal, external=external,
                         zip64_sizes=any(key in values for key in ('size', 'compressed'))))
        at += CENTRAL.size + name_size + extra_size
    need(at == offset + size, 'zip-envelope-directory')
    return rows


def _deflate(stream, offset, row, length, need):
    decoder, seen, crc, remaining = zlib.decompressobj(-15), 0, 0, row['compressed']
    while remaining:
        amount = min(CHUNK, remaining)
        pending = _read(stream, offset, amount, length, need)
        offset += amount
        remaining -= amount
        while pending:
            previous = len(pending)
            body = decoder.decompress(pending, min(CHUNK, row['size'] - seen + 1))
            pending = decoder.unconsumed_tail
            need(not decoder.unused_data and
                 (body or len(pending) < previous or decoder.eof), 'zip-envelope-deflate')
            seen += len(body)
            crc = zlib.crc32(body, crc)
            need(seen <= row['size'], 'zip-envelope-deflate')
            if decoder.eof:
                need(not pending and remaining == 0, 'zip-envelope-deflate')
    need(decoder.eof and not decoder.unconsumed_tail and not decoder.unused_data and
         seen == row['size'] and crc & U32 == row['crc'], 'zip-envelope-deflate')


def _locals(stream, length, rows, directory_at, need, inspect_metadata):
    ordered, at, metadata_bytes = sorted(rows, key=lambda row: row['offset']), 0, 0
    for index, row in enumerate(ordered):
        need(row['offset'] == at, 'zip-envelope-coverage')
        end = ordered[index + 1]['offset'] if index + 1 < len(ordered) else directory_at
        raw = _read(stream, at, LOCAL.size, length, need)
        inspect_metadata(raw)
        header = LOCAL.unpack(raw)
        signature, version, flags, method, mtime, mdate, crc, packed, plain, name_size, extra_size = header
        need(signature == b'PK\x03\x04' and
             (version, flags, method, mtime, mdate) == tuple(row[key] for key in
                 ('version', 'flags', 'method', 'mtime', 'mdate')) and
             name_size == len(row['raw_name']) and extra_size <= 4096,
             'zip-envelope-local')
        need(_read(stream, at + LOCAL.size, name_size, length, need) == row['raw_name'],
             'zip-envelope-name')
        extra = _read(stream, at + LOCAL.size + name_size, extra_size, length, need)
        requests = [(key, 8) for key, value in (('size', plain), ('compressed', packed))
                    if value == U32]
        values, metadata, zip64 = _extras(extra, requests, row['raw_name'], False, need, inspect_metadata)
        need(not zip64 or version == 45, 'zip-envelope-zip64')
        for key in metadata.keys() & row['metadata'].keys():
            need(metadata[key] == row['metadata'][key], 'zip-envelope-metadata')
        need('unicode.path' not in metadata or metadata['unicode.path'] == row['name'],
             'zip-envelope-name')
        plain, packed = values.get('size', plain), values.get('compressed', packed)
        deferred = bool(flags & 8)
        need(crc in ((0, row['crc']) if deferred else (row['crc'],)) and
             plain in ((0, row['size']) if deferred else (row['size'],)) and
             packed in ((0, row['compressed']) if deferred else (row['compressed'],)),
             'zip-envelope-local')
        data_at = at + LOCAL.size + name_size + extra_size
        data_end = data_at + row['compressed']
        need(data_at <= data_end <= end <= directory_at, 'zip-envelope-coverage')
        if deferred:
            wide = zip64 or row['zip64_sizes']
            descriptor_size = 20 if wide else 12
            need(end - data_end in (descriptor_size, descriptor_size + 4),
                 'zip-envelope-descriptor')
            descriptor = _read(stream, data_end, end - data_end, length, need)
            inspect_metadata(descriptor)
            if len(descriptor) == descriptor_size + 4:
                need(descriptor[:4] == b'PK\x07\x08', 'zip-envelope-descriptor')
                descriptor = descriptor[4:]
            need(struct.unpack('<IQQ' if wide else '<III', descriptor) ==
                 (row['crc'], row['compressed'], row['size']), 'zip-envelope-descriptor')
        else:
            need(data_end == end, 'zip-envelope-coverage')
        metadata_bytes += data_at - at + end - data_end
        need(metadata_bytes <= MAX_METADATA, 'zip-envelope-budget')
        if method == 8:
            _deflate(stream, data_at, row, length, need)
        at = end
    need(at == directory_at, 'zip-envelope-coverage')


def inspect(stream, need, inspect_metadata, max_file=MAX_FILE, max_entries=MAX_ENTRIES, max_total=MAX_TOTAL):
    """Reject unaccounted bytes/metadata; restore stream zero, never extract.

    Supports single-disk stored/deflate ZIP, fixed ZIP64 end records and signed
    or unsigned size-matched data descriptors. Comments, unknown extras, split
    archives, preambles/trailers and ZIP64 extensible sectors fail closed.
    This is not a privacy receipt: the caller still scans every logical member.
    """
    need(callable(inspect_metadata), 'zip-envelope-metadata-inspection')
    need(all(type(value) is int and 0 < value <= maximum for value, maximum in (
        (max_file, MAX_FILE), (max_entries, MAX_ENTRIES), (max_total, MAX_TOTAL))),
        'zip-envelope-budget')
    try:
        stream.seek(0, 2)
        length = stream.tell()
        need(END.size < length <= max_total + 2 * MAX_METADATA + 98,
             'zip-envelope-budget')
        count, size, offset = _directory(stream, length, max_entries, need, inspect_metadata)
        rows = _central(stream, length, count, size, offset, max_file, max_total, need, inspect_metadata)
        # Reuse the standard parser, but bind every interpreted member back to
        # the exact closed central records; its concat-offset heuristic is denied.
        with zipfile.ZipFile(stream) as archive:
            entries = archive.infolist()
            need(len(entries) == len(rows) and archive.start_dir == offset and
                 archive.comment == b'', 'zip-envelope-directory')
            for entry, row in zip(entries, rows):
                need((entry.filename, entry.orig_filename, entry.header_offset,
                      entry.CRC, entry.compress_size, entry.file_size, entry.flag_bits,
                      entry.compress_type, entry.extra, entry.internal_attr, entry.external_attr) ==
                     (row['name'], row['name'], row['offset'], row['crc'], row['compressed'],
                      row['size'], row['flags'], row['method'], row['extra'], row['internal'],
                      row['external']), 'zip-envelope-directory')
        _locals(stream, length, rows, offset, need, inspect_metadata)
    except (zipfile.BadZipFile, UnicodeError, struct.error, zlib.error,
            ValueError, OverflowError, OSError, EOFError):
        need(False, 'zip-envelope')
    finally:
        stream.seek(0)
