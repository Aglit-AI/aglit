#!/usr/bin/env python3
"""A bounded stdin/stdout bridge to the deployer's own OS credential store."""
import base64
import ctypes as c
import hashlib
import json
import re
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

SERVICE = 'ai.aglit.deployer-secrets.v1'
LIMIT = 1024 * 1024
PART = 2000  # Below Windows' 2560-byte credential blob limit.


class Missing(Exception):
    pass


class LoginKeychainLocked(Exception):
    pass


class MacStore:
    def __init__(self, interactive=True):
        self.s = c.CDLL('/System/Library/Frameworks/Security.framework/Security')
        self.cf = c.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
        self.s.SecKeychainFindGenericPassword.argtypes = [c.c_void_p, c.c_uint32, c.c_char_p, c.c_uint32, c.c_char_p, c.POINTER(c.c_uint32), c.POINTER(c.c_void_p), c.POINTER(c.c_void_p)]
        self.s.SecKeychainAddGenericPassword.argtypes = [c.c_void_p, c.c_uint32, c.c_char_p, c.c_uint32, c.c_char_p, c.c_uint32, c.c_void_p, c.POINTER(c.c_void_p)]
        self.s.SecKeychainItemModifyAttributesAndData.argtypes = [c.c_void_p, c.c_void_p, c.c_uint32, c.c_void_p]
        self.s.SecKeychainItemFreeContent.argtypes = [c.c_void_p, c.c_void_p]
        self.s.SecKeychainOpen.argtypes = [c.c_char_p, c.POINTER(c.c_void_p)]
        self.s.SecKeychainGetStatus.argtypes = [c.c_void_p, c.POINTER(c.c_uint32)]
        self.s.SecKeychainSetUserInteractionAllowed.argtypes = [c.c_bool]
        self.cf.CFRelease.argtypes = [c.c_void_p]
        if not interactive and self.s.SecKeychainSetUserInteractionAllowed(False):
            raise RuntimeError('KEYCHAIN_UNAVAILABLE')

    def login_locked(self):
        keychain, status = c.c_void_p(), c.c_uint32()
        # Read-only classification of the original user's login keychain. An
        # authentication/session error alone never authorizes an unlock retry.
        if self.s.SecKeychainOpen(str(Path.home() / 'Library/Keychains/login.keychain-db').encode(), c.byref(keychain)):
            return False
        try:
            return self.s.SecKeychainGetStatus(keychain, c.byref(status)) == 0 and not status.value & 1
        finally:
            self.cf.CFRelease(keychain)

    def find(self, account):
        service, account = SERVICE.encode(), account.encode()
        size, data, item = c.c_uint32(), c.c_void_p(), c.c_void_p()
        status = self.s.SecKeychainFindGenericPassword(None, len(service), service, len(account), account, c.byref(size), c.byref(data), c.byref(item))
        if status == -25300:
            # A concurrent signer may temporarily omit the original login
            # keychain from discovery. Query that existing store explicitly;
            # never alter the signing searchlist or credential access controls.
            keychain = c.c_void_p()
            if self.s.SecKeychainOpen(str(Path.home() / 'Library/Keychains/login.keychain-db').encode(), c.byref(keychain)):
                raise RuntimeError('KEYCHAIN_UNAVAILABLE')
            try:
                status = self.s.SecKeychainFindGenericPassword(keychain, len(service), service, len(account), account, c.byref(size), c.byref(data), c.byref(item))
            finally:
                self.cf.CFRelease(keychain)
        if status == -25300:
            raise Missing()
        if status == -25293 and self.login_locked():
            raise LoginKeychainLocked()
        if status:
            raise RuntimeError('KEYCHAIN_UNAVAILABLE')
        try:
            return c.string_at(data, size.value), item
        finally:
            self.s.SecKeychainItemFreeContent(None, data)

    def get(self, account):
        value, item = self.find(account)
        self.cf.CFRelease(item)
        return value

    def put(self, account, value):
        try:
            _, item = self.find(account)
        except Missing:
            service, name = SERVICE.encode(), account.encode()
            status = self.s.SecKeychainAddGenericPassword(None, len(service), service, len(name), name, len(value), value, None)
        else:
            try:
                status = self.s.SecKeychainItemModifyAttributesAndData(item, None, len(value), value)
            finally:
                self.cf.CFRelease(item)
        if status:
            raise RuntimeError('KEYCHAIN_WRITE_FAILED')


class WindowsStore:
    class Credential(c.Structure):
        _fields_ = [('Flags', c.c_uint32), ('Type', c.c_uint32), ('TargetName', c.c_wchar_p), ('Comment', c.c_wchar_p), ('LastWritten', c.c_uint64), ('CredentialBlobSize', c.c_uint32), ('CredentialBlob', c.c_void_p), ('Persist', c.c_uint32), ('AttributeCount', c.c_uint32), ('Attributes', c.c_void_p), ('TargetAlias', c.c_wchar_p), ('UserName', c.c_wchar_p)]

    def __init__(self):
        self.api = c.WinDLL('Advapi32.dll', use_last_error=True)
        self.api.CredReadW.argtypes = [c.c_wchar_p, c.c_uint32, c.c_uint32, c.POINTER(c.c_void_p)]
        self.api.CredWriteW.argtypes = [c.POINTER(self.Credential), c.c_uint32]
        self.api.CredFree.argtypes = [c.c_void_p]

    def target(self, account):
        return SERVICE + '/' + account

    def get(self, account):
        pointer = c.c_void_p()
        if not self.api.CredReadW(self.target(account), 1, 0, c.byref(pointer)):
            if c.get_last_error() == 1168:
                raise Missing()
            raise RuntimeError('KEYCHAIN_UNAVAILABLE')
        try:
            item = c.cast(pointer, c.POINTER(self.Credential)).contents
            if item.Type != 1 or item.CredentialBlobSize > 2560:
                raise RuntimeError('INVALID_CREDENTIAL')
            return c.string_at(item.CredentialBlob, item.CredentialBlobSize)
        finally:
            self.api.CredFree(pointer)

    def put(self, account, value):
        if len(value) > 2560:
            raise ValueError('Credential too large')
        blob = c.create_string_buffer(value)
        item = self.Credential()
        item.Type, item.TargetName, item.UserName = 1, self.target(account), account
        item.CredentialBlobSize, item.CredentialBlob = len(value), c.cast(blob, c.c_void_p)
        item.Persist = 2  # Current user's credential, persisted on this machine.
        if not self.api.CredWriteW(c.byref(item), 0):
            raise RuntimeError('KEYCHAIN_WRITE_FAILED')


def main():
    raw = sys.stdin.buffer.read(2 * LIMIT + 1)
    if len(raw) > 2 * LIMIT:
        raise ValueError('Request too large')
    request = json.loads(raw)
    operation = request.get('operation') if isinstance(request, dict) else None
    expected = {'version', 'operation', 'project', 'name'} | ({'payloadBase64'} if operation == 'write' else set())
    if not isinstance(request, dict) or set(request) != expected or type(request.get('version')) is not int or request.get('version') != 1 or operation not in ('read', 'write', 'describe'):
        raise ValueError('Invalid request')
    if any(not isinstance(request[k], str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,254}', request[k]) for k in ('project', 'name')):
        raise ValueError('Invalid scope')
    value = None
    if operation == 'write':
        value = base64.b64decode(request['payloadBase64'], validate=True)
        if len(value) > LIMIT or base64.b64encode(value).decode() != request['payloadBase64']:
            raise ValueError('Invalid payload')
    # Validate the entire input before opening or modifying the credential store.
    store = MacStore(interactive=operation == 'write') if sys.platform == 'darwin' else WindowsStore() if sys.platform == 'win32' else None
    if store is None:
        raise RuntimeError('UNSUPPORTED_PLATFORM')
    account = request['project'] + '/' + request['name']
    if operation == 'write':
        encoded, generation = request['payloadBase64'], uuid.uuid4().hex
        parts = [encoded[i:i + PART] for i in range(0, len(encoded), PART)] or ['']
        for index, part in enumerate(parts):
            store.put(account + '/' + generation + '/' + str(index), part.encode('ascii'))
        meta = {'version': 1, 'generation': generation, 'parts': len(parts), 'bytes': len(value), 'sha256': hashlib.sha256(value).hexdigest(), 'updatedAt': datetime.now(timezone.utc).isoformat()}
        # Publish the manifest only after all new chunks exist. Keep previous chunks
        # so an in-progress reader can finish its original generation.
        store.put(account, json.dumps(meta, separators=(',', ':')).encode())
        return meta
    meta = json.loads(store.get(account))
    if set(meta) != {'version', 'generation', 'parts', 'bytes', 'sha256', 'updatedAt'} or type(meta['version']) is not int or meta['version'] != 1 or not re.fullmatch(r'[a-f0-9]{32}', meta['generation']) or type(meta['parts']) is not int or not 1 <= meta['parts'] <= 700 or type(meta['bytes']) is not int or not 0 <= meta['bytes'] <= LIMIT or not re.fullmatch(r'[a-f0-9]{64}', meta['sha256']) or not isinstance(meta['updatedAt'], str):
        raise ValueError('Invalid manifest')
    encoded = b''.join(store.get(account + '/' + meta['generation'] + '/' + str(i)) for i in range(meta['parts']))
    value = base64.b64decode(encoded, validate=True)
    if len(value) != meta['bytes'] or hashlib.sha256(value).hexdigest() != meta['sha256']:
        raise ValueError('Incomplete credential')
    return {**meta, **({'payloadBase64': encoded.decode('ascii')} if operation == 'read' else {})}


try:
    print(json.dumps({'ok': True, 'result': main()}))
except Missing:
    print(json.dumps({'ok': False, 'code': 'NOT_FOUND'}))
    sys.exit(2)
except LoginKeychainLocked:
    print(json.dumps({'ok': False, 'code': 'LOGIN_KEYCHAIN_LOCKED', 'nativeStatus': -25293}))
    sys.exit(1)
except Exception:
    # Never print exception objects, request bytes or native credential contents.
    print(json.dumps({'ok': False, 'code': 'KEYCHAIN_OPERATION_FAILED'}))
    sys.exit(1)
