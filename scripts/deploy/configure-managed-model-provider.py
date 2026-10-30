#!/usr/bin/env python3
"""Seed public provider settings; the existing local signer retains the device key."""
import argparse
import json
import os
from pathlib import Path
import re
import stat
import tempfile


def closed_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError('Duplicate settings field; original preserved')
            result[key] = value
        return result
    return json.loads(raw, object_pairs_hook=pairs)


def configure(profile, device_id):
    if not re.fullmatch(r'[a-f0-9]{16}', device_id):
        raise ValueError('Registered managed device ID required')
    profile = Path(profile)
    info = profile.lstat()
    if not profile.is_absolute() or profile.resolve() != profile or not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
        raise ValueError('Original runtime profile required')
    preset = closed_json(Path(__file__).with_name('managed-model-provider.json').read_bytes())
    endpoint = preset['customEndpoints'][0]
    if (set(preset) != {'chatProvider', 'chatModel', 'chatEndpointId', 'customEndpoints'}
            or preset['chatProvider'] != 'aglit' or preset['chatModel'] != 'default'
            or preset['chatEndpointId'] != 'aglit-model-proxy' or len(preset['customEndpoints']) != 1
            or endpoint['id'] != preset['chatEndpointId'] or endpoint['endpointUrl'] != 'https://models.aglit.ai'
            or endpoint['headers'] != [] or endpoint['capabilities'] != ['chat']):
        raise ValueError('Reviewed public model endpoint configuration required')
    file = profile / 'system-settings.json'
    lock = profile / '.managed-model-provider.lock'
    lock_fd = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    temporary = None
    try:
        before = None
        raw = None
        try:
            fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW)
        except FileNotFoundError:
            data = {}
        else:
            try:
                before = os.fstat(fd)
                if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or before.st_uid != os.getuid() or before.st_size > 1048576:
                    raise ValueError('Bounded original settings file required')
                with os.fdopen(fd, 'rb', closefd=False) as stream:
                    raw = stream.read(1048577)
                if len(raw) > 1048576:
                    raise ValueError('Bounded original settings file required')
                data = closed_json(raw)
            finally:
                os.close(fd)
        if not isinstance(data, dict) or not isinstance(data.get('settings', {}), dict):
            raise ValueError('Unsupported settings preserved')
        settings = data.setdefault('settings', {})
        if settings.get('remoteAccessDeviceId', device_id) != device_id:
            raise ValueError('Different device profile preserved')
        provider = settings.get('providerSettings', {})
        if not isinstance(provider, dict) or not isinstance(provider.get('customEndpoints', []), list):
            raise ValueError('Unsupported provider settings preserved')
        endpoints = provider.get('customEndpoints', [])
        if any(not isinstance(value, dict) for value in endpoints):
            raise ValueError('Unsupported endpoint registry preserved')
        matches = [value for value in endpoints if value.get('id') == endpoint['id']]
        if len(matches) > 1 or (matches and (matches[0].get('endpointUrl') != endpoint['endpointUrl'] or matches[0].get('headers', []) != [])):
            raise ValueError('Conflicting endpoint preserved')
        model = provider.get('chatModel') if provider.get('chatProvider') == 'aglit' else None
        settings['remoteAccessDeviceId'] = device_id
        settings['providerSettings'] = {**provider, **preset,
            'chatModel': model if isinstance(model, str) and model.strip() else preset['chatModel'],
            'customEndpoints': endpoints if matches else [*endpoints, endpoint]}
        if raw is not None and closed_json(raw) == data:
            return False
        fd, temporary = tempfile.mkstemp(prefix='.managed-model-provider-', dir=profile)
        with os.fdopen(fd, 'wb') as stream:
            os.fchmod(stream.fileno(), stat.S_IMODE(before.st_mode) if before else 0o600)
            stream.write((json.dumps(data, indent=2) + '\n').encode())
            stream.flush()
            os.fsync(stream.fileno())
        if before:
            current = file.lstat()
            stamp = lambda value: (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns, value.st_ctime_ns)
            if stamp(current) != stamp(before) or file.read_bytes() != raw:
                raise ValueError('Concurrent settings update preserved')
            os.replace(temporary, file)
        else:
            os.link(temporary, file)  # Never overwrite a concurrently created profile.
        return True
    finally:
        if temporary is not None:
            Path(temporary).unlink(missing_ok=True)
        os.close(lock_fd)
        lock.unlink()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--profile', required=True)
    parser.add_argument('--device-id', required=True)
    args = parser.parse_args()
    updated = configure(args.profile, args.device_id)
    print(json.dumps({'provider': 'aglit', 'endpointId': 'aglit-model-proxy', 'updated': updated, 'deviceKeyChanged': False}))
