#!/usr/bin/env python3
"""Create only the caller's private temporary signing keychain; secrets use stdin."""
import base64, ctypes as c, hashlib, json, os, pathlib, plistlib, sys

stage="input"
status_code=None
diagnostics={}
def main():
    global stage,status_code
    raw=sys.stdin.buffer.read(2*1024*1024+1)
    if len(raw)>2*1024*1024: raise ValueError()
    value=json.loads(raw)
    if set(value)!={'keychain','keychainPassword','pkcs12Password','pkcs12Base64'}: raise ValueError()
    target=pathlib.Path(value['keychain']); parent=target.parent
    stat=parent.lstat()
    if not target.is_absolute() or parent.resolve()!=parent or parent.parent!=pathlib.Path.home()/'Library'/'Keychains' or not parent.is_dir() or not parent.name.startswith('aglit-desktop-signing-') or stat.st_uid!=os.getuid() or stat.st_mode&0o077 or target.exists(): raise ValueError()
    if not all(isinstance(value[k],str) and value[k] for k in value): raise ValueError()
    password=value['keychainPassword'].encode()
    payload=base64.b64decode(value['pkcs12Base64'],validate=True)
    if not payload or len(payload)>1024*1024: raise ValueError()
    cf=c.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    sec=c.CDLL('/System/Library/Frameworks/Security.framework/Security')
    ref=c.c_void_p; u32=c.c_uint32; size=c.c_long
    cf.CFStringCreateWithCString.argtypes=[ref,c.c_char_p,u32];cf.CFStringCreateWithCString.restype=ref
    cf.CFDataCreate.argtypes=[ref,ref,size];cf.CFDataCreate.restype=ref
    cf.CFArrayCreate.argtypes=[ref,c.POINTER(ref),size,ref];cf.CFArrayCreate.restype=ref
    cf.CFRelease.argtypes=[ref]
    sec.SecKeychainSetUserInteractionAllowed.argtypes=[c.c_bool]
    if sec.SecKeychainSetUserInteractionAllowed(False): raise ValueError()
    sec.SecKeychainCreate.argtypes=[c.c_char_p,u32,ref,c.c_bool,ref,c.POINTER(ref)]
    sec.SecKeychainUnlock.argtypes=[ref,u32,ref,c.c_bool]
    sec.SecTrustedApplicationCreateFromPath.argtypes=[c.c_char_p,c.POINTER(ref)]
    sec.SecAccessCreate.argtypes=[ref,ref,c.POINTER(ref)]
    refs=[]
    def keep(x):
        if not x: raise ValueError()
        refs.append(x);return x
    def ok(status):
        global status_code
        if status:
            status_code=int(status);raise ValueError()
    try:
        chain=ref();ok(sec.SecKeychainCreate(os.fsencode(target),len(password),password,False,None,c.byref(chain)));keep(chain)
        os.chmod(target,0o600)
        sec.SecKeychainGetKeychainVersion.argtypes=[ref,c.POINTER(u32)]
        version=u32();ok(sec.SecKeychainGetKeychainVersion(chain,c.byref(version)))
        diagnostics['ownedKeychainVersion']=int(version.value)

        ok(sec.SecKeychainUnlock(chain,len(password),password,True))
        apps=[]
        for binary in [b'/usr/bin/codesign',b'/usr/bin/security',os.fsencode(sys.executable)]:
            app=ref();ok(sec.SecTrustedApplicationCreateFromPath(binary,c.byref(app)));apps.append(keep(app))
        array=keep(cf.CFArrayCreate(None,(ref*len(apps))(*[x.value for x in apps]),len(apps),None))
        label=keep(cf.CFStringCreateWithCString(None,b'Aglit temporary Desktop signing',0x08000100))
        access=ref();ok(sec.SecAccessCreate(label,array,c.byref(access)));keep(access)
        passphrase=keep(cf.CFStringCreateWithCString(None,value['pkcs12Password'].encode(),0x08000100))
        data=keep(cf.CFDataCreate(None,payload,len(payload)))
        cf.CFDictionaryCreateMutable.argtypes=[ref,size,ref,ref];cf.CFDictionaryCreateMutable.restype=ref
        cf.CFDictionarySetValue.argtypes=[ref,ref,ref]
        options=keep(cf.CFDictionaryCreateMutable(None,0,None,None))
        # Mandatory explicit target: never import to the default/login keychain.
        cf.CFDictionarySetValue(options,ref.in_dll(sec,'kSecImportExportKeychain'),chain)
        cf.CFDictionarySetValue(options,ref.in_dll(sec,'kSecImportExportAccess'),access)
        cf.CFDictionarySetValue(options,ref.in_dll(sec,'kSecImportExportPassphrase'),passphrase)
        sec.SecPKCS12Import.argtypes=[ref,ref,c.POINTER(ref)]
        items=ref();stage="scoped-pkcs12-import"
        ok(sec.SecPKCS12Import(data,options,c.byref(items)))
        if items:keep(items)
        cf.CFArrayGetCount.argtypes=[ref];cf.CFArrayGetCount.restype=size
        cf.CFArrayGetValueAtIndex.argtypes=[ref,size];cf.CFArrayGetValueAtIndex.restype=ref
        cf.CFDictionaryCreateMutable.argtypes=[ref,size,ref,ref];cf.CFDictionaryCreateMutable.restype=ref
        cf.CFDictionarySetValue.argtypes=[ref,ref,ref]
        sec.SecItemCopyMatching.argtypes=[ref,c.POINTER(ref)]
        sec.SecKeychainItemCopyKeychain.argtypes=[ref,c.POINTER(ref)]
        sec.SecKeychainGetPath.argtypes=[ref,c.POINTER(u32),ref]
        sec.SecKeychainItemCopyAccess.argtypes=[ref,c.POINTER(ref)]
        sec.SecKeychainItemSetAccessWithPassword.argtypes=[ref,ref,u32,ref]
        query=keep(cf.CFDictionaryCreateMutable(None,0,None,None))
        search_list=keep(cf.CFArrayCreate(None,(ref*1)(chain.value),1,None))
        constant=lambda name:ref.in_dll(sec,name)
        for key,value_ref in [('kSecClass',constant('kSecClassKey')),('kSecAttrKeyClass',constant('kSecAttrKeyClassPrivate')),('kSecMatchSearchList',search_list),('kSecReturnRef',ref.in_dll(cf,'kCFBooleanTrue')),('kSecMatchLimit',constant('kSecMatchLimitAll'))]:
            cf.CFDictionarySetValue(query,constant(key),value_ref)
        stage="owned-private-key-query"
        matched=ref();ok(sec.SecItemCopyMatching(query,c.byref(matched)));keep(matched)
        if cf.CFArrayGetCount(matched)!=1:raise ValueError()
        count=0
        for index in range(1):
            item=cf.CFArrayGetValueAtIndex(matched,index)
            stage="owned-private-key-binding"
            actual_chain=ref();ok(sec.SecKeychainItemCopyKeychain(item,c.byref(actual_chain)));keep(actual_chain)
            path_size=u32(4096);path_buffer=c.create_string_buffer(path_size.value)
            ok(sec.SecKeychainGetPath(actual_chain,c.byref(path_size),path_buffer))
            if os.path.realpath(os.fsdecode(path_buffer.raw[:path_size.value].rstrip(bytes([0]))))!=str(target):raise ValueError()
            sec.SecAccessCopyACLList.argtypes=[ref,c.POINTER(ref)]
            sec.SecACLGetAuthorizations.argtypes=[ref,c.POINTER(u32),c.POINTER(u32)]
            stage="owned-private-key-initialize-partition"
            sec.SecKeyCreateSignature.argtypes=[ref,ref,ref,c.POINTER(ref)];sec.SecKeyCreateSignature.restype=ref
            message=b'Aglit temporary Desktop signing context proof v1'
            message_data=keep(cf.CFDataCreate(None,message,len(message)))
            algorithm=ref.in_dll(sec,'kSecKeyAlgorithmRSASignatureMessagePKCS1v15SHA256')
            signature_error=ref()
            signature=sec.SecKeyCreateSignature(item,algorithm,message_data,c.byref(signature_error))
            if signature_error:keep(signature_error)
            if not signature:
                cf.CFErrorGetCode.argtypes=[ref];cf.CFErrorGetCode.restype=size
                if signature_error:status_code=int(cf.CFErrorGetCode(signature_error))
                raise ValueError()
            keep(signature)
            stage="owned-key-pinned-certificate-match"
            certificates_query=keep(cf.CFDictionaryCreateMutable(None,0,None,None))
            for query_key,query_value in [('kSecClass',constant('kSecClassCertificate')),('kSecMatchSearchList',search_list),('kSecReturnRef',ref.in_dll(cf,'kCFBooleanTrue')),('kSecMatchLimit',constant('kSecMatchLimitAll'))]:
                cf.CFDictionarySetValue(certificates_query,constant(query_key),query_value)
            certificates=ref();ok(sec.SecItemCopyMatching(certificates_query,c.byref(certificates)));keep(certificates)
            sec.SecCertificateCopyData.argtypes=[ref];sec.SecCertificateCopyData.restype=ref
            sec.SecCertificateCopyKey.argtypes=[ref];sec.SecCertificateCopyKey.restype=ref
            cf.CFDataGetLength.argtypes=[ref];cf.CFDataGetLength.restype=size
            cf.CFDataGetBytePtr.argtypes=[ref];cf.CFDataGetBytePtr.restype=ref
            public_key=None
            for cert_index in range(cf.CFArrayGetCount(certificates)):
                cert_value=cf.CFArrayGetValueAtIndex(certificates,cert_index)
                der=keep(sec.SecCertificateCopyData(cert_value))
                cert_bytes=c.string_at(cf.CFDataGetBytePtr(der),cf.CFDataGetLength(der))
                if hashlib.sha1(cert_bytes).hexdigest()=='736f7c4a5fd0613affbea1085d3efcd9cd62d005':
                    if public_key:raise ValueError()
                    public_key=keep(sec.SecCertificateCopyKey(cert_value))
                    owned_leaf=cert_value
            if not public_key:raise ValueError()
            sec.SecKeyVerifySignature.argtypes=[ref,ref,ref,ref,c.POINTER(ref)];sec.SecKeyVerifySignature.restype=c.c_bool
            verify_error=ref()
            verified=sec.SecKeyVerifySignature(public_key,algorithm,message_data,signature,c.byref(verify_error))
            if verify_error:keep(verify_error)
            if not verified:raise ValueError()
            diagnostics['ownedPrivateKeyMatchesPinnedLeaf']=True
            stage="owned-code-signing-identity-binding"
            sec.SecIdentityCreateWithCertificate.argtypes=[ref,ref,c.POINTER(ref)]
            sec.SecIdentityCopyPrivateKey.argtypes=[ref,c.POINTER(ref)]
            identity=ref();ok(sec.SecIdentityCreateWithCertificate(chain,owned_leaf,c.byref(identity)));keep(identity)
            identity_key=ref();ok(sec.SecIdentityCopyPrivateKey(identity,c.byref(identity_key)));keep(identity_key)
            identity_chain=ref();ok(sec.SecKeychainItemCopyKeychain(identity_key,c.byref(identity_chain)));keep(identity_chain)
            identity_size=u32(4096);identity_path=c.create_string_buffer(identity_size.value)
            ok(sec.SecKeychainGetPath(identity_chain,c.byref(identity_size),identity_path))
            bound=os.path.realpath(os.fsdecode(identity_path.raw[:identity_size.value].rstrip(bytes([0]))))==str(target)
            diagnostics['codeSigningIdentityPrivateKeyIsOwned']=bound
            if not bound:raise ValueError()
            stage="owned-code-signing-certificate-trust"
            sec.SecPolicyCreateCodeSigning.argtypes=[];sec.SecPolicyCreateCodeSigning.restype=ref
            policy=keep(sec.SecPolicyCreateCodeSigning())
            chain_certs=[owned_leaf]+[cf.CFArrayGetValueAtIndex(certificates,i) for i in range(cf.CFArrayGetCount(certificates)) if cf.CFArrayGetValueAtIndex(certificates,i)!=owned_leaf]
            trust_certs=keep(cf.CFArrayCreate(None,(ref*len(chain_certs))(*chain_certs),len(chain_certs),None))
            sec.SecTrustCreateWithCertificates.argtypes=[ref,ref,c.POINTER(ref)]
            sec.SecTrustSetKeychains.argtypes=[ref,ref]
            sec.SecTrustSetNetworkFetchAllowed.argtypes=[ref,c.c_bool]
            sec.SecTrustEvaluateWithError.argtypes=[ref,c.POINTER(ref)];sec.SecTrustEvaluateWithError.restype=c.c_bool
            trust=ref();ok(sec.SecTrustCreateWithCertificates(trust_certs,policy,c.byref(trust)));keep(trust)
            ok(sec.SecTrustSetKeychains(trust,search_list));ok(sec.SecTrustSetNetworkFetchAllowed(trust,False))
            trust_error=ref();trusted=sec.SecTrustEvaluateWithError(trust,c.byref(trust_error))
            if trust_error:keep(trust_error)
            diagnostics['ownedCodeSigningCertificateTrusted']=bool(trusted)
            if not trusted:
                cf.CFErrorGetCode.argtypes=[ref];cf.CFErrorGetCode.restype=size
                if trust_error:status_code=int(cf.CFErrorGetCode(trust_error))
                raise ValueError()



            diagnostics['ownedKeyProofSigned']=True
            stage="owned-private-key-refresh-access"
            refreshed=ref();ok(sec.SecKeychainItemCopyAccess(item,c.byref(refreshed)));keep(refreshed)
            class Prompt(c.Structure):
                _fields_=[('version',c.c_uint16),('flags',c.c_uint16)]
            sec.SecACLCopySimpleContents.argtypes=[ref,c.POINTER(ref),c.POINTER(ref),c.POINTER(Prompt)]
            sec.SecACLSetSimpleContents.argtypes=[ref,ref,ref,c.POINTER(Prompt)]
            cf.CFStringGetLength.argtypes=[ref];cf.CFStringGetLength.restype=size
            cf.CFStringGetCString.argtypes=[ref,ref,size,u32];cf.CFStringGetCString.restype=c.c_bool
            required={'apple-tool:','apple:','codesign:'}
            def partition_acl(access_value):
                acl_values=ref();ok(sec.SecAccessCopyACLList(access_value,c.byref(acl_values)));keep(acl_values)
                matches=[]
                for acl_index in range(cf.CFArrayGetCount(acl_values)):
                    acl_value=cf.CFArrayGetValueAtIndex(acl_values,acl_index)
                    tags=(u32*64)();length=u32(64)
                    ok(sec.SecACLGetAuthorizations(acl_value,tags,c.byref(length)))
                    if 0x10002 in list(tags)[:length.value]:matches.append(acl_value)
                if len(matches)!=1:raise ValueError()
                return matches[0]
            def contents(acl_value):
                applications=ref();description=ref();prompt=Prompt()
                ok(sec.SecACLCopySimpleContents(acl_value,c.byref(applications),c.byref(description),c.byref(prompt)))
                if applications:keep(applications)
                keep(description)
                length=cf.CFStringGetLength(description)*4+1
                if length>65536:raise ValueError()
                buffer=c.create_string_buffer(length)
                if not cf.CFStringGetCString(description,buffer,length,0x08000100):raise ValueError()
                value=plistlib.loads(bytes.fromhex(buffer.value.decode()))
                if set(value)!={'Partitions'} or not isinstance(value['Partitions'],list):raise ValueError()
                return applications,prompt,set(value['Partitions'])
            stage="owned-partition-read"
            existing=partition_acl(refreshed);applications,prompt,old_ids=contents(existing)
            diagnostics['requiredPartitionsPreviouslyPresent']=required.issubset(old_ids)
            diagnostics['previousPartitionCount']=len(old_ids)
            encoded=plistlib.dumps({'Partitions':sorted(required)},fmt=plistlib.FMT_XML).hex().encode()
            description=keep(cf.CFStringCreateWithCString(None,encoded,0x08000100))
            stage="owned-partition-update"
            ok(sec.SecACLSetSimpleContents(existing,applications,description,c.byref(prompt)))
            ok(sec.SecKeychainItemSetAccessWithPassword(item,refreshed,len(password),password))
            stage="owned-partition-readback"
            readback=ref();ok(sec.SecKeychainItemCopyAccess(item,c.byref(readback)));keep(readback)
            _,_,new_ids=contents(partition_acl(readback))
            if new_ids!=required:raise ValueError()
            diagnostics['requiredPartitionsVerified']=True
            stage="owned-codesign-standard-sign-acl"
            sec.SecAccessCopyMatchingACLList.argtypes=[ref,ref];sec.SecAccessCopyMatchingACLList.restype=ref
            sec.SecTrustedApplicationValidateWithPath.argtypes=[ref,c.c_char_p]
            sign_acls=keep(sec.SecAccessCopyMatchingACLList(readback,ref.in_dll(sec,'kSecACLAuthorizationSign')))
            trusted=False
            for sign_index in range(cf.CFArrayGetCount(sign_acls)):
                sign_acl=cf.CFArrayGetValueAtIndex(sign_acls,sign_index)
                sign_apps=ref();sign_description=ref();sign_prompt=Prompt()
                ok(sec.SecACLCopySimpleContents(sign_acl,c.byref(sign_apps),c.byref(sign_description),c.byref(sign_prompt)))
                if sign_description:keep(sign_description)
                if not sign_apps:continue
                keep(sign_apps)
                for app_index in range(cf.CFArrayGetCount(sign_apps)):
                    sign_app=cf.CFArrayGetValueAtIndex(sign_apps,app_index)
                    if sec.SecTrustedApplicationValidateWithPath(sign_app,b'/usr/bin/codesign')==0:trusted=True
            diagnostics['codesignStandardSignTrusted']=trusted
            if not trusted:raise ValueError()

            count+=1
        if count!=1:raise ValueError()
        print('{"ready":true}')
    finally:
        for item in reversed(refs):cf.CFRelease(item)
try: main()
except Exception:
    print(json.dumps({"ready":False,"stage":stage,"status":status_code,**diagnostics}),file=sys.stderr);sys.exit(1)
