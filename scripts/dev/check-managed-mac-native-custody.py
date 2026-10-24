#!/usr/bin/env python3
"""Actual Mac kernel occurrence + focused native custody parser/alias regression."""
import importlib.util,os,pathlib,tempfile
ROOT=pathlib.Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('custody',ROOT/'scripts/deploy/customer-qualification-maintenance-mac.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
uid=os.getuid();process,executable=m.occurrence(os.getpid(),uid)
assert process['pid']==os.getpid() and pathlib.Path(executable).resolve()==pathlib.Path(executable)
assert len(process['birthDigest'])==len(process['executableSha256'])==64
actual_owned_rows=len(m.process_rows(uid));original_run=m.run
m.run=lambda *args,**kwargs:f' -2 99 1 /usr/libexec/dhcp6d\n 0 100 1 \n {uid} 101 1 /fixture/tart\n'.encode()
assert m.process_rows(uid)==[{'pid':101,'parent':1,'executable':'/fixture/tart'}]
m.run=lambda *args,**kwargs:f' {uid} 101 1 \n'.encode()
try:m.process_rows(uid)
except RuntimeError:pass
else:raise AssertionError('Unknown owned row must refuse')
m.run=original_run
with tempfile.TemporaryDirectory(prefix='aglit-native-custody-') as temporary:
    root=pathlib.Path(temporary).resolve();binary=root/'tart.app/Contents/MacOS/tart';binary.parent.mkdir(parents=True);binary.write_bytes(b'fixture')
    alias=root/'tart';alias.symlink_to(binary);other=root/'other';other.write_bytes(b'other')
    tart={'pid':101,'birthDigest':'a'*64,'executableSha256':'b'*64};vz={'pid':102,'birthDigest':'c'*64,'executableSha256':'d'*64}
    rows=[{'pid':101,'executable':str(alias)},{'pid':102,'executable':str(m.VZ_EXECUTABLE)}]
    m.process_rows=lambda uid:rows
    m.occurrence=lambda pid,uid:(tart,str(binary)) if pid==101 else (vz,str(m.VZ_EXECUTABLE))
    m.responsible_pid=lambda pid:101
    disk={'fd':3,'dev':4,'ino':5};m.virtualization_disk_handle=lambda *args:disk
    seen=[];arguments=['run','--no-graphics','test-vm']
    def run(argv,data=None,maximum=1048576):
        seen.append(argv)
        if argv[0]=='/bin/ps':return (str(alias)+' '+' '.join(arguments)).encode()
        assert argv[0]=='/usr/bin/codesign' and '-R' in argv
        assert argv[-2] in [m.TART_PUBLISHER,m.VZ_PUBLISHER]
        return b''
    m.run=run
    value={'owner':{'uid':uid},'original':{'vmId':'test-vm'}}
    result=m.original_vm_processes(value,{'vmDirectory':str(root),'vmDisk':{}})
    assert result=={'tart':tart,'virtualization':{'process':vz,'responsiblePid':101,'diskHandle':disk}}
    assert m.original_vm_processes(value,{},result)==result
    arguments[:]=['run','--net-softnet','test-vm']
    assert m.original_vm_processes(value,{},result)==result
    arguments[:]=['run','--no-graphics','--suspendable','test-vm']
    assert m.original_vm_processes(value,{},result)==result
    for rejected in [['run','--no-graphics','--suspendable','different-vm'],
                     ['run','--suspendable','--no-graphics','test-vm'],
                     ['run','--suspendable','test-vm'],
                     ['run','--no-graphics','--suspendable','--unreviewed-flag','test-vm']]:
        arguments[:]=rejected
        try:m.original_vm_processes(value,{})
        except RuntimeError:pass
        else:raise AssertionError('Unadmitted suspendable tuple must refuse')
    arguments[:]=['run','--no-graphics','different-vm']
    try:m.original_vm_processes(value,{})
    except RuntimeError:pass
    else:raise AssertionError('Other VM must refuse')
    arguments[:]=['run','--unreviewed-flag','test-vm']
    try:m.original_vm_processes(value,{})
    except RuntimeError:pass
    else:raise AssertionError('Unknown native flag must refuse')
    arguments[:]=['run','--no-graphics','test-vm'];alias.unlink();alias.symlink_to(other)
    try:m.original_vm_processes(value,{})
    except RuntimeError:pass
    else:raise AssertionError('Invocation alias swap must refuse')
print({'passed':13,'actualNativeKernelOccurrence':True,'actualOwnedProcessRows':actual_owned_rows,'TartBoundary':'local adapters; physical cohort admission checked separately'})
