"""One selected-source public ICNS compressed-byte email coincidence.

The trusted inspector supplies the selected Git blob. Exact full-byte identity
and closed format checks bind only the eight reviewed bytes, never an image or
all compressed chunks. All other bytes, encodings and categories remain scanned.
"""
import hashlib
import re
import zlib

_SOURCE_SHA256 = 'd4cc960aa12d35047a3fbed5932d5c7a334e685c9078b886e1ab6c46c5abfa2c'
_SOURCE_BYTES = 1686959
_MATCH_START, _MATCH_END = 895852, 895860
_MATCH_SHA256 = 'be25b8d0263e589d4ff56467b16a311e027ccc060f30f3ae5b6614f5c0f3e2ec'
_ELEMENTS = (b'ic12', b'ic07', b'ic13', b'ic08', b'ic04', b'ic14',
             b'ic09', b'ic05', b'ic10', b'ic11', b'info')
_PNG_ELEMENTS = frozenset((b'ic12', b'ic07', b'ic13', b'ic08',
                           b'ic14', b'ic09', b'ic10', b'ic11'))


def _need(condition):
    if not condition:
        raise ValueError('Exact public icon occurrence proof required')


def ranges(source, source_blob, body):
    _need(type(source) is str and re.fullmatch('[a-f0-9]{40}', source) is not None)
    _need(type(source_blob) is bytes and type(body) is bytes and
          len(source_blob) == len(body) == _SOURCE_BYTES and
          len(body) <= 2 * 1024**2 and body == source_blob and
          hashlib.sha256(source_blob).hexdigest() == _SOURCE_SHA256)
    _need(body[:4] == b'icns' and int.from_bytes(body[4:8], 'big') == len(body))
    at, elements, matched = 8, [], False
    while at < len(body):
        _need(at + 8 <= len(body))
        kind, size = body[at:at + 4], int.from_bytes(body[at + 4:at + 8], 'big')
        _need(size >= 8 and at + size <= len(body))
        elements.append(kind)
        if kind in _PNG_ELEMENTS:
            begin, end = at + 8, at + size
            _need(body[begin:begin + 8] == b'\x89PNG\r\n\x1a\n')
            pos, chunks, idat = begin + 8, [], False
            while pos < end:
                _need(pos + 12 <= end and len(chunks) < 128)
                length = int.from_bytes(body[pos:pos + 4], 'big')
                chunk = body[pos + 4:pos + 8]
                start, finish = pos + 8, pos + 8 + length
                _need(finish + 4 <= end and chunk in (b'IHDR', b'sRGB', b'eXIf', b'IDAT', b'IEND'))
                _need(zlib.crc32(chunk + body[start:finish]) & 0xffffffff ==
                      int.from_bytes(body[finish:finish + 4], 'big'))
                if chunk == b'IHDR':
                    _need(not chunks and length == 13)
                if chunk == b'IDAT':
                    idat = True
                if chunk == b'IEND':
                    _need(length == 0 and finish + 4 == end and idat)
                if start <= _MATCH_START < finish:
                    _need(kind == b'ic10' and chunk == b'IDAT' and
                          _MATCH_END <= finish and not matched)
                    matched = True
                chunks.append(chunk)
                pos = finish + 4
            _need(pos == end and chunks[0] == b'IHDR' and chunks[-1] == b'IEND')
        at += size
    _need(at == len(body) and tuple(elements) == _ELEMENTS and matched and
          hashlib.sha256(body[_MATCH_START:_MATCH_END]).hexdigest() == _MATCH_SHA256)
    return [(_MATCH_START, _MATCH_END)]
