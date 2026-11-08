import ctypes as c, hashlib, json, os, pathlib, sys, base64, plistlib, stat
os.umask(0o077)
request=json.load(sys.stdin)
assert set(request)=={'artifactRoot','target','material','entitlements','timestamp','requirements','identifier','flags','deep','force'}
root=pathlib.Path(request['artifactRoot']);binary=pathlib.Path(request['target']);material=request.pop('material')
assert root.is_absolute() and root.resolve()==root and '/.aglit-ai/pipelines/mobile-staging-ios/' in str(root)
assert root.name=='AglitAI.app' and plistlib.loads((root/'Info.plist').read_bytes())['CFBundleIdentifier']=='ai.aglit.mobile.staging'
assert binary.is_absolute() and binary.resolve()==binary and binary.stat().st_uid==os.getuid() and (binary==root or root in binary.parents)
assert material['teamId']=='JXF6MR68Q8' and isinstance(material['pkcs12Password'],str) and material['pkcs12Password']
assert request['timestamp']=='none' and request['flags']==[] and request['deep'] is False and request['force'] is True and request['identifier'] is None and request['requirements'] is None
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
sec.SecItemCopyMatching.argtypes = [ref, c.POINTER(ref)]
sec.SecCertificateCopyData.argtypes = [ref]
sec.SecCertificateCopyData.restype = ref
try:
    constant=lambda n:ref.in_dll(sec,n)
    cf.CFDataCreate.argtypes=[ref,ref,size];cf.CFDataCreate.restype=ref
    cf.CFStringCreateWithCString.argtypes=[ref,c.c_char_p,u32];cf.CFStringCreateWithCString.restype=ref
    archive=base64.b64decode(material['pkcs12Base64'],validate=True)
    blob=keep(cf.CFDataCreate(None,archive,len(archive)))
    options=keep(cf.CFDictionaryCreateMutable(None,0,None,None))
    password=keep(cf.CFStringCreateWithCString(None,material['pkcs12Password'].encode(),134217984))
    cf.CFDictionarySetValue(options,constant('kSecImportExportPassphrase'),password)
    cf.CFDictionarySetValue(options,constant('kSecImportToMemoryOnly'),ref.in_dll(cf,'kCFBooleanTrue'))
    sec.SecPKCS12Import.argtypes=[ref,ref,c.POINTER(ref)]
    imported=ref();stage='memory-only-import';ok(sec.SecPKCS12Import(blob,options,c.byref(imported)));keep(imported)
    assert cf.CFArrayGetCount(imported)==1
    cf.CFDictionaryGetValue.argtypes=[ref,ref];cf.CFDictionaryGetValue.restype=ref
    row=cf.CFArrayGetValueAtIndex(imported,0)
    identity=cf.CFDictionaryGetValue(row,constant('kSecImportItemIdentity'));assert identity
    sec.SecIdentityCopyCertificate.argtypes=[ref,c.POINTER(ref)]
    cert=ref();ok(sec.SecIdentityCopyCertificate(identity,c.byref(cert)));keep(cert)
    certdata=keep(sec.SecCertificateCopyData(cert));der=c.string_at(cf.CFDataGetBytePtr(certdata),cf.CFDataGetLength(certdata))
    assert hashlib.sha256(der).hexdigest()==material['certificateSha256'].replace(':','').lower()
    assert hashlib.sha1(der).hexdigest()=='8e4b9c8251d10ac7cbb9a220ad75fb31924c5329'
    proof['identityImportedToMemoryOnly']=True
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
