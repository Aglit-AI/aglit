import ctypes as c, hashlib, json, os, pathlib, sys
request = json.load(sys.stdin)
if not set(request) == {'context', 'target', 'identity', 'keychain', 'entitlements', 'timestamp', 'requirements', 'identifier', 'flags', 'deep', 'force'}:
    raise ValueError('Invalid private Desktop signing operation')
context = pathlib.Path(request['context'])
binary = pathlib.Path(request['target'])
if not (context.parent.name.startswith('aglit-desktop-signing-') and context.name == 'context.json'):
    raise ValueError('Invalid private Desktop signing operation')
if not (context.resolve() == context and context.stat().st_uid == os.getuid() and (context.stat().st_mode & 63 == 0)):
    raise ValueError('Invalid private Desktop signing operation')
if not (context.parent.stat().st_uid == os.getuid() and context.parent.stat().st_mode & 63 == 0):
    raise ValueError('Invalid private Desktop signing operation')
if not str(context.parent).startswith(str(pathlib.Path.home() / 'Library' / 'Keychains') + '/'):
    raise ValueError('Invalid private Desktop signing operation')
value = json.loads(context.read_text())
chain_path = pathlib.Path(value['keychain'])
if not (set(value) == {'kind', 'ownerPid', 'keychain', 'identity', 'certificateSha1'} and value['kind'] == 'aglit-temporary-desktop-signing-v1'):
    raise ValueError('Invalid private Desktop signing operation')
if not (chain_path == context.parent / 'signing.keychain-db' and chain_path.resolve() == chain_path and (chain_path.stat().st_uid == os.getuid()) and (chain_path.stat().st_mode & 63 == 0)):
    raise ValueError('Invalid private Desktop signing operation')
if not (value['certificateSha1'] == '037d572d42c4c78722434cc7d3932889aae140b0' and value['identity'] == 'Developer ID Application: Aglit AI, Inc. (8DVJD3J343)'):
    raise ValueError('Invalid private Desktop signing operation')
if type(value['ownerPid']) is not int or value['ownerPid'] <= 1:
    raise ValueError('Invalid signing context owner')
os.kill(value['ownerPid'], 0)
if not (request['identity'] in [value['identity'], value['certificateSha1'], value['certificateSha1'].upper()] and request['keychain'] == str(chain_path)):
    raise ValueError('Invalid private Desktop signing operation')
if not (binary.is_absolute() and binary.resolve() == binary and (binary.stat().st_uid == os.getuid())):
    raise ValueError('Invalid private Desktop signing operation')
if not (request['flags'] in [[], ['runtime']] and isinstance(request['deep'], bool) and isinstance(request['force'], bool)):
    raise ValueError('Invalid private Desktop signing operation')
if not (isinstance(request['timestamp'], str) and request['timestamp']):
    raise ValueError('Invalid private Desktop signing operation')
sec = c.CDLL('/System/Library/Frameworks/Security.framework/Security')
cf = c.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
ref = c.c_void_p
size = c.c_long
u32 = c.c_uint32
refs = []
proof = {}
stage = 'open'
sec.SecKeychainSetUserInteractionAllowed.argtypes = [c.c_bool]
if not sec.SecKeychainSetUserInteractionAllowed(False) == 0:
    raise ValueError('Invalid private Desktop signing operation')

def keep(x):
    if not x:
        raise ValueError()
    refs.append(x)
    return x

def ok(status):
    proof['status'] = int(status)
    if status:
        raise ValueError()
cf.CFRelease.argtypes = [ref]
cf.CFArrayCreate.argtypes = [ref, c.POINTER(ref), size, ref]
cf.CFArrayCreate.restype = ref
cf.CFArrayGetCount.argtypes = [ref]
cf.CFArrayGetCount.restype = size
cf.CFArrayGetValueAtIndex.argtypes = [ref, size]
cf.CFArrayGetValueAtIndex.restype = ref
cf.CFDictionaryCreateMutable.argtypes = [ref, size, ref, ref]
cf.CFDictionaryCreateMutable.restype = ref
cf.CFDictionarySetValue.argtypes = [ref, ref, ref]
cf.CFDataGetLength.argtypes = [ref]
cf.CFDataGetLength.restype = size
cf.CFDataGetBytePtr.argtypes = [ref]
cf.CFDataGetBytePtr.restype = ref
sec.SecKeychainOpen.argtypes = [c.c_char_p, c.POINTER(ref)]
sec.SecItemCopyMatching.argtypes = [ref, c.POINTER(ref)]
sec.SecCertificateCopyData.argtypes = [ref]
sec.SecCertificateCopyData.restype = ref
try:
    chain = ref()
    ok(sec.SecKeychainOpen(os.fsencode(chain_path), c.byref(chain)))
    keep(chain)
    search = keep(cf.CFArrayCreate(None, (ref * 1)(chain.value), 1, None))
    query = keep(cf.CFDictionaryCreateMutable(None, 0, None, None))
    constant = lambda n: ref.in_dll(sec, n)
    for k, v in [('kSecClass', constant('kSecClassCertificate')), ('kSecMatchSearchList', search), ('kSecReturnRef', ref.in_dll(cf, 'kCFBooleanTrue')), ('kSecMatchLimit', constant('kSecMatchLimitAll'))]:
        cf.CFDictionarySetValue(query, constant(k), v)
    certificates = ref()
    ok(sec.SecItemCopyMatching(query, c.byref(certificates)))
    keep(certificates)
    leaf = None
    for i in range(cf.CFArrayGetCount(certificates)):
        cert = cf.CFArrayGetValueAtIndex(certificates, i)
        data = keep(sec.SecCertificateCopyData(cert))
        der = c.string_at(cf.CFDataGetBytePtr(data), cf.CFDataGetLength(data))
        if hashlib.sha1(der).hexdigest() == value['certificateSha1']:
            leaf = cert
    if not leaf:
        raise ValueError()
    stage = 'identity'
    sec.SecIdentityCreateWithCertificate.argtypes = [ref, ref, c.POINTER(ref)]
    identity = ref()
    ok(sec.SecIdentityCreateWithCertificate(chain, leaf, c.byref(identity)))
    keep(identity)
    sec.SecIdentityCopyPrivateKey.argtypes = [ref, c.POINTER(ref)]
    key = ref()
    ok(sec.SecIdentityCopyPrivateKey(identity, c.byref(key)))
    keep(key)
    sec.SecKeychainItemCopyKeychain.argtypes = [ref, c.POINTER(ref)]
    actual = ref()
    ok(sec.SecKeychainItemCopyKeychain(key, c.byref(actual)))
    keep(actual)
    sec.SecKeychainGetPath.argtypes = [ref, c.POINTER(u32), ref]
    n = u32(4096)
    buffer = c.create_string_buffer(n.value)
    ok(sec.SecKeychainGetPath(actual, c.byref(n), buffer))
    if not os.path.realpath(os.fsdecode(buffer.raw[:n.value].rstrip(bytes([0])))) == str(chain_path):
        raise ValueError('Invalid private Desktop signing operation')
    proof['identityKeyIsOwned'] = True
    stage = 'static-code'
    cf.CFURLCreateFromFileSystemRepresentation.argtypes = [ref, c.c_char_p, size, c.c_bool]
    cf.CFURLCreateFromFileSystemRepresentation.restype = ref
    encoded = os.fsencode(binary)
    url = keep(cf.CFURLCreateFromFileSystemRepresentation(None, encoded, len(encoded), False))
    sec.SecStaticCodeCreateWithPath.argtypes = [ref, u32, c.POINTER(ref)]
    code = ref()
    ok(sec.SecStaticCodeCreateWithPath(url, 0, c.byref(code)))
    keep(code)
    if not request['force']:
        sec.SecStaticCodeCheckValidity.argtypes = [ref, u32, ref]
        if not sec.SecStaticCodeCheckValidity(code, 0, None) == -67062:
            raise ValueError('Invalid private Desktop signing operation')
    stage = 'signer-create'
    parameters = keep(cf.CFDictionaryCreateMutable(None, 0, None, None))
    cf.CFDictionarySetValue(parameters, constant('kSecCodeSignerIdentity'), identity)
    cf.CFDictionarySetValue(parameters, constant('kSecCodeSignerRequireTimestamp'), ref.in_dll(cf, 'kCFBooleanFalse' if request['timestamp'] == 'none' else 'kCFBooleanTrue'))
    cf.CFStringCreateWithCString.argtypes = [ref, c.c_char_p, u32]
    cf.CFStringCreateWithCString.restype = ref
    cf.CFDataCreate.argtypes = [ref, ref, size]
    cf.CFDataCreate.restype = ref

    def string(text):
        return keep(cf.CFStringCreateWithCString(None, text.encode(), 134217984))

    def data(raw):
        return keep(cf.CFDataCreate(None, raw, len(raw)))

    def public_file(name):
        p = pathlib.Path(name)
        if not (p.is_absolute() and p.resolve() == p and p.is_file() and (p.stat().st_size <= 1048576)):
            raise ValueError('Invalid private Desktop signing operation')
        return p.read_bytes()
    if request['timestamp'] not in ['none', 'default']:
        import urllib.parse
        url = urllib.parse.urlsplit(request['timestamp'])
        if not (url.scheme in ['http', 'https'] and url.hostname and (not url.username) and (not url.password)):
            raise ValueError('Invalid private Desktop signing operation')
        cf.CFURLCreateWithString.argtypes = [ref, ref, ref]
        cf.CFURLCreateWithString.restype = ref
        cf.CFDictionarySetValue(parameters, constant('kSecCodeSignerTimestampServer'), keep(cf.CFURLCreateWithString(None, string(request['timestamp']), None)))
    if request['flags']:
        cf.CFNumberCreate.argtypes = [ref, c.c_int, ref]
        cf.CFNumberCreate.restype = ref
        flags = c.c_int32(65536)
        cf.CFDictionarySetValue(parameters, constant('kSecCodeSignerFlags'), keep(cf.CFNumberCreate(None, 3, c.byref(flags))))
    if request['identifier'] is not None:
        if not (isinstance(request['identifier'], str) and 0 < len(request['identifier']) <= 512 and ('\x00' not in request['identifier'])):
            raise ValueError('Invalid private Desktop signing operation')
        cf.CFDictionarySetValue(parameters, constant('kSecCodeSignerIdentifier'), string(request['identifier']))
    if request['entitlements'] is not None:
        import plistlib
        raw = public_file(request['entitlements'])
        if not isinstance(plistlib.loads(raw), dict):
            raise ValueError('Invalid private Desktop signing operation')
        xml = plistlib.dumps(plistlib.loads(raw), fmt=plistlib.FMT_XML, sort_keys=False)
        import struct
        entitlement_blob = struct.pack('>II', 0xfade7171, len(xml) + 8) + xml
        cf.CFDictionarySetValue(parameters, constant('kSecCodeSignerEntitlements'), data(entitlement_blob))
    if request['requirements'] is not None:
        req = request['requirements']
        if not (set(req) == {'type', 'value'} and req['type'] in ['inline', 'file']):
            raise ValueError('Invalid private Desktop signing operation')
        raw = public_file(req['value']) if req['type'] == 'file' else req['value'].encode()
        cf.CFDictionarySetValue(parameters, constant('kSecCodeSignerRequirements'), data(raw) if raw.startswith(bytes.fromhex('fade0c')) else string(raw.decode()))
    sec.SecCodeSignerCreate.argtypes = [ref, u32, c.POINTER(ref)]
    signer = ref()
    ok(sec.SecCodeSignerCreate(parameters, (4 if request['deep'] else 0) | (512 if request['entitlements'] else 0), c.byref(signer)))
    keep(signer)
    stage = 'sign'
    sec.SecCodeSignerAddSignature.argtypes = [ref, ref, u32]
    ok(sec.SecCodeSignerAddSignature(signer, code, 0))
    proof['signed'] = True
except Exception as error:
    proof['signed'] = False
    proof['stage'] = stage
    proof['exceptionType'] = type(error).__name__
finally:
    for x in reversed(refs):
        cf.CFRelease(x)
print(json.dumps(proof))
if not proof.get('signed'):
    sys.exit(1)
