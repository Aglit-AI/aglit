"""Public SDK contact occurrences from published or reviewed license sources.

The trusted scanner supplies exact release Git blobs. Only an individual email
span is proved; the rest of each original member remains subject to scanning.
No caller URL, package directory, email domain or transformed member is trusted.
"""
import hashlib
import json
from pathlib import Path
import re

SOURCE_PATHS = ('packages/sdk/LICENSE', 'packages/sdk/package.json')
_MEMBERS = {
    'Contents/Resources/app.asar.unpacked/node_modules/@aglit-ai/sdk/LICENSE': SOURCE_PATHS[0],
    'Contents/Resources/app.asar.unpacked/node_modules/@aglit-ai/sdk/package.json': SOURCE_PATHS[1],
}
_ROLES = {
    'sdk-commercial-license-contact': SOURCE_PATHS[0],
    'sdk-license-question-contact': SOURCE_PATHS[0],
    'sdk-package-author-contact': SOURCE_PATHS[1],
}
_PACKET_SHA256 = 'c3531c814b44efa55f375f6c750028e7a0c6c80cb12eb52f8e16eaadc8093b84'
_MAX_BYTES = 16384


class ProofUnavailable(Exception):
    """Exact reviewed public source cannot be established."""


def _need(value):
    if not value:
        raise ProofUnavailable('public-sdk-proof-unavailable')


def _sha(value):
    return hashlib.sha256(value).hexdigest()


def _unique(pairs):
    result = {}
    for key, value in pairs:
        _need(key not in result)
        result[key] = value
    return result


def _packet():
    try:
        with Path(__file__).with_name('public-sdk-provenance.json').open('rb') as stream:
            raw = stream.read(_MAX_BYTES + 1)
        _need(0 < len(raw) <= _MAX_BYTES and _sha(raw) == _PACKET_SHA256)
        value = json.loads(raw, object_pairs_hook=_unique)
        _need(type(value) is dict and set(value) == {
            'kind', 'package', 'version', 'registryTarball', 'publishedFiles', 'rules'} and
            value['kind'] == 'aglit-public-sdk-provenance-v1' and
            value['package'] == '@aglit-ai/sdk' and value['version'] == '0.1.10')
        archive = value['registryTarball']
        _need(type(archive) is dict and set(archive) == {'url', 'bytes', 'sha256', 'integrity'} and
              archive['url'] == 'https://registry.npmjs.org/@aglit-ai/sdk/-/sdk-0.1.10.tgz' and
              type(archive['bytes']) is int and archive['bytes'] == 47563 and
              archive['sha256'] == '7076b832a1da78a762f11864ca01c21ebd024028a101772a4e6663cdb3c084a2' and
              archive['integrity'] == 'sha512-BIHh86iIJ9UnobaaKES2rbULIV7g5Ig1g4B/foZ1/H+dwhYwOPAmVj7k2Z000MsyDEk2FSu7AExD7vKjdn4U/w==')
        files = value['publishedFiles']
        _need(type(files) is dict and set(files) == {'LICENSE', 'package.json'})
        for name, size, digest in (
                ('LICENSE', 2615, '05b415c87e02e574ffca52cdf8283454695dbe069b6382f727a5e42f6200b9ec'),
                ('package.json', 1660, 'b7c186c2fc5f82676c0f62240ea5aab8f1a5ff10286c3280c537200423bebe1b')):
            row = files[name]
            _need(type(row) is dict and set(row) == ({'bytes', 'sha256', 'body'} if name == 'package.json' else {'bytes', 'sha256'}) and
                  type(row['bytes']) is int and row['bytes'] == size and row['sha256'] == digest)
        _need(type(files['package.json']['body']) is str)
        published = files['package.json']['body'].encode('utf-8')
        _need(len(published) == files['package.json']['bytes'] and _sha(published) == files['package.json']['sha256'])
        metadata = json.loads(published, object_pairs_hook=_unique)
        _need(type(metadata) is dict and metadata.get('name') == value['package'] and
              metadata.get('version') == value['version'] and metadata.get('author') == 'Aglit AI <support@aglit.ai>')
        rules, seen = value['rules'], set()
        _need(type(rules) is list and len(rules) == len(_ROLES))
        for rule in rules:
            _need(type(rule) is dict and set(rule) == {
                'role', 'sourcePath', 'publishedMember', 'context', 'contextSha256',
                'matchOffset', 'matchBytes', 'matchSha256'})
            role = rule['role']
            _need(type(role) is str and role in _ROLES and role not in seen and
                  rule['sourcePath'] == _ROLES[role] and
                  rule['publishedMember'] == 'package/' + Path(rule['sourcePath']).name and
                  type(rule['context']) is str)
            seen.add(role)
            context = rule['context'].encode('utf-8')
            start, size = rule['matchOffset'], rule['matchBytes']
            _need(0 < len(context) <= 1024 and _sha(context) == rule['contextSha256'] and
                  type(start) is int and type(size) is int and
                  0 < start < start + size <= len(context) and 0 < size <= 128 and
                  _sha(context[start:start + size]) == rule['matchSha256'])
            if role == 'sdk-package-author-contact':
                _need(published.count(context) == 1)
        _need(seen == set(_ROLES))
        return value
    except ProofUnavailable:
        raise
    except Exception:
        raise ProofUnavailable('public-sdk-proof-unavailable') from None


class Provenance:
    def __init__(self, source, blobs, source_provenance):
        _need(type(source) is str and re.fullmatch('[a-f0-9]{40}', source) and
              type(blobs) is dict and set(blobs) == set(SOURCE_PATHS) and
              all(type(body) is bytes and 0 < len(body) <= _MAX_BYTES for body in blobs.values()))
        packet = _packet()
        license = packet['publishedFiles']['LICENSE']
        license_source = blobs[SOURCE_PATHS[0]]
        _need(len(license_source) == license['bytes'] and _sha(license_source) == license['sha256'] or
              source_provenance.reviewed_license(license_source))
        try:
            metadata = json.loads(blobs[SOURCE_PATHS[1]], object_pairs_hook=_unique)
        except Exception:
            raise ProofUnavailable('public-sdk-proof-unavailable') from None
        _need(type(metadata) is dict and metadata.get('name') == packet['package'] and
              type(metadata.get('version')) is str and
              re.fullmatch(r'0[.]1[.](?:0|[1-9][0-9]*)', metadata['version']) and
              metadata.get('author') == 'Aglit AI <support@aglit.ai>')
        # The evidence version identifies the published contact spans, not the bundled SDK.
        # Every allowed byte still requires an exact reviewed source blob and public context.
        self._source, self._blobs, self._packet = source, dict(blobs), packet
        self._source_provenance = source_provenance

    def applies(self, member, platform):
        return platform == 'mac' and type(member) is str and member in _MEMBERS

    def prove(self, member, body, start, end, category, platform):
        if (not self.applies(member, platform) or category != 'email-address' or
                type(body) is not bytes or not 0 < len(body) <= _MAX_BYTES or
                type(start) is not int or type(end) is not int or not 0 <= start < end <= len(body)):
            return None
        source_path = _MEMBERS[member]
        original = self._blobs[source_path]
        if body != original:
            return None
        if source_path == SOURCE_PATHS[0] and self._source_provenance.reviewed_license_contact(original, start, end):
            return {'role': 'sdk-reviewed-license-sales-contact', 'sourceCommit': self._source,
                    'sourcePath': source_path, 'sourceBlobSha256': _sha(original),
                    'maskStart': start, 'maskEnd': end}
        for rule in self._packet['rules']:
            context = rule['context'].encode('utf-8')
            if rule['sourcePath'] != source_path or original.count(context) != 1:
                continue
            at = original.index(context) + rule['matchOffset']
            if start != at or end != at + rule['matchBytes']:
                continue
            published = self._packet['publishedFiles'][Path(source_path).name]
            return {'role': rule['role'], 'sourceCommit': self._source,
                    'sourcePath': source_path, 'sourceBlobSha256': _sha(original),
                    'package': self._packet['package'], 'version': self._packet['version'],
                    'publishedSourcePath': rule['publishedMember'],
                    'publishedSourceBytes': published['bytes'], 'publishedSourceSha256': published['sha256'],
                    'archiveBytes': self._packet['registryTarball']['bytes'],
                    'archiveSha256': self._packet['registryTarball']['sha256'],
                    'integrity': self._packet['registryTarball']['integrity'],
                    'contextSha256': rule['contextSha256'], 'matchSha256': rule['matchSha256'],
                    'start': start, 'end': end, 'maskStart': start, 'maskEnd': end}
        return None
