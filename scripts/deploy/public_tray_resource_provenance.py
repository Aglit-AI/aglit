"""Exact selected-source Retina tray resource, including its native seal keys.

Only the public pathname and the two parsed XML key spans are email-rule
coincidences. Resource bytes and every other category remain fully inspected.
"""
import base64
import hashlib
import math
import re
import xml.etree.ElementTree as ET

SOURCE_PATH = 'packages/desktop-app/resources/assets/icons/aglit-trayTemplate@2x.png'
RESOURCE_KEY = 'Resources/assets/icons/aglit-trayTemplate@2x.png'
RESOURCE_NAMES = ('Aglit AI.app/Contents/' + RESOURCE_KEY, 'Contents/' + RESOURCE_KEY)
SEAL_NAMES = ('Aglit AI.app/Contents/_CodeSignature/CodeResources',
              'Contents/_CodeSignature/CodeResources')
_SOURCES = {
    (461, '5355e99845bc15d674876c36cc977e446198fa2d92f244b8fb2a2d179cced63d'),  # Black chevron artwork.
    (854, '7ae38913faea8b131146a6ac78337d1fdf37cb23e826213efdc12e366714ea3a'),
    (779, '6c0ce9461d665fc9c721041b3af7fe0d75501f5295670d3ab3719ab1885ef30e'),
    (1183, 'b7ca282662ee5b4f205561b407550319c37e920033a228f6d4bc63e26caea3ea'),
}
_DOCTYPE = b'<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">'


def _need(value):
    if not value:
        raise ValueError('Exact public tray resource proof required')


def source(source_commit, blob):
    _need(type(source_commit) is str and re.fullmatch('[a-f0-9]{40}', source_commit))
    _need(type(blob) is bytes and (len(blob), hashlib.sha256(blob).hexdigest()) in _SOURCES and
          blob.startswith(b'\x89PNG\r\n\x1a\n'))
    return blob


def name_sources(name, source_commit, blob):
    if name not in RESOURCE_NAMES:
        return []
    source(source_commit, blob)
    return [SOURCE_PATH]


def resource(source_commit, blob, body):
    _need(type(body) is bytes and body == source(source_commit, blob))


def _value(node, depth=0):
    _need(depth <= 32 and not node.attrib and
          (node.tail is None or not node.tail.strip()))
    children = list(node)
    if node.tag == 'dict':
        _need(not (node.text or '').strip() and len(children) % 2 == 0)
        result = {}
        for index in range(0, len(children), 2):
            key = children[index]
            _need(key.tag == 'key' and not key.attrib and not list(key) and
                  type(key.text) is str and 0 < len(key.text) <= 4096 and
                  (key.tail is None or not key.tail.strip()) and key.text not in result)
            result[key.text] = _value(children[index + 1], depth + 1)
        return result
    _need(not children)
    text = node.text or ''
    if node.tag == 'data':
        return base64.b64decode(re.sub(r'\s', '', text), validate=True)
    if node.tag == 'string':
        return text
    if node.tag in ('true', 'false'):
        _need(not text.strip())
        return node.tag == 'true'
    if node.tag == 'integer':
        _need(re.fullmatch('-?[0-9]+', text) is not None)
        return int(text)
    if node.tag == 'real':
        value = float(text)
        _need(math.isfinite(value))
        return value
    _need(False)


def ranges(source_commit, blob, body):
    _need(type(body) is bytes and 0 < len(body) <= 2 * 1024**2 and b'\x00' not in body)
    # No entities, internal DTDs, processing instructions or comments can create
    # a second interpretation of a key. The native plist's fixed DTD is inert.
    document = body.replace(_DOCTYPE, b'', 1)
    _need(b'<!' not in document and document.count(b'<?') <= 1 and
          (b'<?' not in document or document.startswith(b'<?xml version="1.0" encoding="UTF-8"?>')))
    root = ET.fromstring(document)
    _need(root.tag == 'plist' and root.attrib == {'version': '1.0'} and
          len(root) == 1 and not (root.text or '').strip())
    value = _value(root[0])
    _need(type(value) is dict and set(value) == {'files', 'files2', 'rules', 'rules2'} and
          all(type(value[key]) is dict for key in value))
    if RESOURCE_KEY not in value['files'] and RESOURCE_KEY not in value['files2']:
        return []
    expected = source(source_commit, blob)
    _need(value['files'].get(RESOURCE_KEY) == hashlib.sha1(expected).digest() and
          value['files2'].get(RESOURCE_KEY) == {'hash2': hashlib.sha256(expected).digest()})
    # Exactly two semantic keys must also have the exact literal spelling.
    # An encoded target key cannot substitute an extra rule/value occurrence.
    def key_count(value):
        return sum((key == RESOURCE_KEY) + key_count(child)
                   for key, child in value.items()) if type(value) is dict else 0
    needle = b'<key>' + RESOURCE_KEY.encode() + b'</key>'
    spans = [(match.start() + 5, match.end() - 6)
             for match in re.finditer(re.escape(needle), body)]
    _need(key_count(value) == 2 and len(spans) == 2 and body.count(RESOURCE_KEY.encode()) == 2)
    return spans
